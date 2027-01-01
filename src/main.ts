// The page: editor, output, the same program in other languages, and the
// phrase book. Programs run in a web worker so a runaway loop can't freeze the
// page. The program being edited and the reader's phrases stay in localStorage.

import { NaturalLanguageTranslator } from './translator';
import { runProgram, parseProgram, type Pause, type RunResult } from './runtime';
import { generate, TARGET_LABELS, TARGET_EXTENSIONS, type Target } from './codegen';
import { EXAMPLES } from './examples';
import { KEYWORDS, KEYWORD_WORDS } from './keywords';
import { encodeShareHash, decodeShareHash } from './share';
import { applyPhrases } from './phrases';
import { highlight, insideTextOrNote } from './highlight';
import { parseSentence, explainLine, drawSentence } from './diagram';
import {
  DEFAULT_MAPPINGS,
  CATEGORY_LABELS,
  type LanguageMapping,
  type MappingCategory,
} from './mappings';

const USER_MAPPINGS_KEY = 'langide-web.userMappings.v1';
const USE_DEFAULTS_KEY  = 'langide-web.useDefaults';
const SOURCE_KEY        = 'langide-web.source.v1';
const SHOW_CODE_KEY     = 'langide-web.showCode';
const TARGET_KEY        = 'langide-web.target';
const PREVIOUS_KEY      = 'langide-web.previous.v1'; // own work replaced by a link, file or example
const DIAGRAM_KEY       = 'langide-web.diagram';
const THEME_KEY         = 'theme'; // shared with the rest of j4den.com

const FINGERS = matchMedia('(pointer: coarse)');
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD = IS_MAC ? '⌘' : 'Ctrl+';
const SHIFT = IS_MAC ? '⇧' : 'Shift+';

interface AppState {
  source: string;
  showCode: boolean;
  target: Target;
  useDefaults: boolean;
  userMappings: LanguageMapping[];
  filterCategory: MappingCategory | 'all';
  searchText: string;
  errorLine: number | null;
  running: boolean;
  fromLink: boolean; // showing a shared program nobody has edited yet
}

const state: AppState = {
  source: loadSource(),
  showCode: readStorage(SHOW_CODE_KEY) === 'true',
  target: loadTarget(),
  useDefaults: loadUseDefaults(),
  userMappings: loadUserMappings(),
  filterCategory: 'all',
  searchText: '',
  errorLine: null,
  running: false,
  fromLink: false,
};

// Persistence helpers — storage can throw (private mode, quota), and the
// app should keep working without it

function readStorage(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writeStorage(key: string, value: string): boolean {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

function loadUserMappings(): LanguageMapping[] {
  try {
    const raw = readStorage(USER_MAPPINGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as LanguageMapping[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(m => m && typeof m.customSyntax === 'string' && typeof m.equivalentSyntax === 'string')
      .map(m => ({
        ...m,
        category: m.category in CATEGORY_LABELS ? m.category : 'other',
        description: typeof m.description === 'string' ? m.description : 'User-defined',
        isDefault: false,
      }));
  } catch {
    return [];
  }
}

function saveUserMappings(): void {
  writeStorage(USER_MAPPINGS_KEY, JSON.stringify(state.userMappings));
}

function loadUseDefaults(): boolean {
  const v = readStorage(USE_DEFAULTS_KEY);
  return v === null ? true : v === 'true';
}

function saveUseDefaults(): void {
  writeStorage(USE_DEFAULTS_KEY, String(state.useDefaults));
}

function loadSource(): string {
  return readStorage(SOURCE_KEY) ?? EXAMPLES[0].code;
}

function loadTarget(): Target {
  const v = readStorage(TARGET_KEY);
  return v && v in TARGET_LABELS ? v as Target : 'c';
}

let saveTimer: number | undefined;
const flashTimers = new Map<string, number>();

function saveSource(announce: boolean): void {
  window.clearTimeout(saveTimer);
  saveTimer = undefined;
  // Reading someone else's link must not overwrite your own saved program
  if (state.fromLink && !announce) return;
  if (state.fromLink) keepLinked();
  const ok = writeStorage(SOURCE_KEY, state.source);
  if (announce) flash('#save-status', ok ? 'Saved' : "Can't save here (private window?)");
}

// Autosave shortly after typing stops
function queueSave(): void {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => saveSource(false), 400);
}

// Short status text that clears itself
function flash(sel: string, text: string): void {
  const status = qs<HTMLElement>(sel);
  status.textContent = text;
  window.clearTimeout(flashTimers.get(sel));
  flashTimers.set(sel, window.setTimeout(() => { status.textContent = ''; }, 1800));
}

const isOwnWork = (code: string | null): code is string =>
  !!code && code.trim() !== '' && code !== BLANK && !EXAMPLES.some(e => e.code === code);

// A linked program becomes yours on the first edit or save; what you had before
// moves to "Your previous program"
function keepLinked(): void {
  state.fromLink = false;
  const before = readStorage(SOURCE_KEY);
  if (isOwnWork(before) && before !== state.source) writeStorage(PREVIOUS_KEY, before);
}

// Running. In a worker when the browser has one, so Stop always works; inline
// otherwise. A program that asks or waits stops there, and is run again from
// the top with the answers so far (see runtime.ts).

interface Session { source: string; answers: string[]; waitsDone: number; seed: number; byHand: boolean; shown: string; }

let worker: Worker | null = null;
let workerBroken = false;
let session: Session | null = null;
let waitTimer: number | undefined;
// A one-off note to show under the next run's output
let pendingNote: string | null = null;

function getWorker(): Worker | null {
  if (workerBroken || typeof Worker === 'undefined') return null;
  if (!worker) {
    try {
      worker = new Worker('langide-worker.js?v=3');
    } catch {
      workerBroken = true;
      return null;
    }
  }
  return worker;
}

function setRunning(on: boolean, status = 'Running'): void {
  state.running = on;
  qs<HTMLButtonElement>('#stop-btn').hidden = !on;
  qs<HTMLSpanElement>('#run-status').textContent = on ? status : '';
}

// `byHand` is false for the run on page load, which mustn't take the focus
function run(byHand = true): void {
  stopRun(false);
  closeAutocomplete();
  qs<HTMLElement>('#output-pane').textContent = '';
  state.errorLine = null;
  renderGutter();
  renderCode();
  session = {
    source: applyPhrases(state.source, state.userMappings),
    answers: [], waitsDone: 0, seed: Math.floor(Math.random() * 2 ** 31), byHand, shown: '',
  };
  step(session);
}

function step(now: Session): void {
  const outputEl = qs<HTMLElement>('#output-pane');
  const { source, answers, waitsDone, seed } = now;
  const w = getWorker();
  if (!w) {
    finishRun(now, runProgram(source, { answers, waitsDone, seed }));
    return;
  }
  setRunning(true);
  let sent = '';
  type Message = { type: 'output'; text: string } | { type: 'clear' } | { type: 'done'; result: RunResult };
  w.onmessage = (e: MessageEvent<Message>) => {
    if (e.data.type === 'done') return finishRun(now, e.data.result);
    sent = e.data.type === 'clear' ? '' : sent + e.data.text;
    // While it retraces its steps there is nothing new to show
    if (now.shown.startsWith(sent)) return;
    now.shown = sent;
    outputEl.textContent = sent;
    outputEl.scrollTop = outputEl.scrollHeight;
  };
  // The worker file failed to load (or crashed), so run inline instead
  w.onerror = () => {
    w.terminate();
    worker = null;
    workerBroken = true;
    setRunning(false);
    finishRun(now, runProgram(source, { answers, waitsDone, seed }));
  };
  w.postMessage({ source, answers, waitsDone, seed });
}

function stopRun(announce: boolean): void {
  window.clearTimeout(waitTimer);
  session = null;
  if (worker && state.running) {
    worker.terminate();
    worker = null;
  }
  if (!state.running) return;
  setRunning(false);
  const outputEl = qs<HTMLElement>('#output-pane');
  outputEl.querySelector('.ask')?.remove();
  if (announce) {
    outputEl.append(el('span', { class: 'out-note' }, 'Stopped.\n'));
    outputEl.scrollTop = outputEl.scrollHeight;
  }
}

function pauseRun(now: Session, pause: Pause): void {
  const outputEl = qs<HTMLElement>('#output-pane');
  if (pause.kind === 'wait') {
    setRunning(true, 'Waiting');
    waitTimer = window.setTimeout(() => { now.waitsDone++; step(now); }, pause.seconds * 1000);
    return;
  }
  setRunning(true, 'Waiting for you');
  const input = el('input', { type: 'text', id: 'ask-input', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', enterkeyhint: 'go', inputmode: pause.wants === 'a number' ? 'decimal' : 'text', 'aria-describedby': 'ask-hint' });
  const hint = el('span', { id: 'ask-hint', class: 'out-note' }, pause.wants);
  const form = el('form', { class: 'ask' }, el('label', { for: 'ask-input' }, pause.name), input, el('button', { type: 'submit' }, 'Enter'), hint);
  // a phone's number keys have no minus
  if (pause.wants === 'a number' && FINGERS.matches) {
    const minus = el('button', { type: 'button', 'aria-label': 'Minus' }, '\u2212');
    minus.addEventListener('mousedown', (e) => e.preventDefault());
    minus.addEventListener('click', () => { input.value = input.value.startsWith('-') ? input.value.slice(1) : '-' + input.value; input.focus(); });
    input.after(minus);
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const typed = input.value.trim();
    if (pause.wants === 'a number' && (typed === '' || !Number.isFinite(Number(typed)))) {
      hint.textContent = 'This one has to be a number.';
      hint.className = 'out-error';
      input.select();
      return;
    }
    if (pause.wants === 'yes or no' && !/^(y|yes|true|1|n|no|false|0)$/i.test(typed)) {
      hint.textContent = 'Answer yes or no.';
      hint.className = 'out-error';
      input.select();
      return;
    }
    form.remove();
    now.answers.push(pause.wants === 'text' ? input.value : typed);
    step(now);
  });
  outputEl.append(form);
  outputEl.scrollTop = outputEl.scrollHeight;
  if (now.byHand) input.focus();
}

function finishRun(now: Session, result: RunResult): void {
  if (now !== session) return;
  setRunning(false);
  const outputEl = qs<HTMLElement>('#output-pane');
  // Streamed chunks are replaced by the complete output (same text)
  outputEl.textContent = result.output;
  now.shown = result.output;

  if (result.pause) return pauseRun(now, result.pause);
  session = null;

  if (!result.success) {
    const msg = result.error ?? 'something went wrong';
    const text = msg.charAt(0).toUpperCase() + msg.slice(1);
    outputEl.append(el('span', { class: 'out-error' }, (result.line ? `Line ${result.line}: ` : '') + text));
    if (result.line) {
      const line = result.line;
      const jump = el('button', { type: 'button', class: 'link-btn' }, `Go to line ${line}`);
      jump.addEventListener('click', () => goToLine(line));
      outputEl.append(' ', jump);
    }
    outputEl.append('\n');
  } else if (!result.output) {
    outputEl.append(el('span', { class: 'out-note' }, 'It ran and had nothing to show. Try: show "Hello"\n'));
  }
  if (pendingNote) {
    outputEl.append(el('span', { class: 'out-note' }, pendingNote + '\n'));
    pendingNote = null;
  }
  outputEl.scrollTop = outputEl.scrollHeight;

  state.errorLine = result.success ? null : result.line ?? null;
  renderGutter();
}

// Translated-code pane — the program as C, Python or JavaScript, kept
// current as you type

let codeTimer: number | undefined;

function queueCode(): void {
  if (!state.showCode) return;
  window.clearTimeout(codeTimer);
  codeTimer = window.setTimeout(renderCode, 150);
}

function renderCode(): void {
  if (!state.showCode) return;
  window.clearTimeout(codeTimer);
  const body = qs<HTMLPreElement>('#code-pane-body');
  const src = applyPhrases(state.source, state.userMappings);
  body.textContent = '';
  try {
    body.append(generate(parseProgram(src), state.target));
  } catch (e) {
    // Mid-edit, C still gets a rough word-for-word version to look at
    const err = e as { message?: string; line?: number };
    const where = err.line ? `line ${err.line}: ` : '';
    body.append(el('span', { class: 'out-error' }, `Can't translate it yet: ${where}${err.message ?? e}\n`));
    if (state.target === 'c') {
      body.append(
        el('span', { class: 'out-note' }, '\nWord for word, it would be:\n\n'),
        new NaturalLanguageTranslator(src).translate(),
      );
    }
  }
}

function setShowCode(on: boolean): void {
  state.showCode = on;
  writeStorage(SHOW_CODE_KEY, String(on));
  qs<HTMLInputElement>('#code-toggle').checked = on;
  qs<HTMLElement>('#code-pane').hidden = !on;
  document.body.classList.toggle('code-open', on);
  renderCode();
}

function setTarget(target: Target): void {
  state.target = target;
  writeStorage(TARGET_KEY, target);
  for (const btn of document.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    const active = btn.dataset.target === target;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  renderCode();
}

// Editor: colouring, line numbers, the error line, indentation keys. The text
// is drawn by #paint under a see-through textarea with the same type.

const MAX_PAINT = 60_000;

function paint(): void {
  const editor = qs<HTMLTextAreaElement>('#editor');
  const under = qs<HTMLElement>('#paint');
  const plain = state.source.length > MAX_PAINT;
  editor.classList.toggle('plain', plain);
  under.textContent = '';
  if (plain) return;
  for (const p of highlight(state.source)) under.append(p.cls ? el('span', { class: 'c-' + p.cls }, p.text) : p.text);
  under.append('\n');
}

// The caret's line, diagrammed under the editor
let diagrammed = '';

function renderDiagram(): void {
  const box = qs<HTMLElement>('#diagram');
  const editor = qs<HTMLTextAreaElement>('#editor');
  if (!qs<HTMLDetailsElement>('#sentence').open) return;
  const caret = editor.selectionStart;
  const start = editor.value.lastIndexOf('\n', caret - 1) + 1;
  const end = editor.value.indexOf('\n', caret);
  const line = editor.value.slice(start, end === -1 ? undefined : end);
  if (line === diagrammed) return;
  diagrammed = line;
  box.textContent = '';
  if (line.length > MAX_LINE) {
    box.append(el('p', {}, 'This line is too long to draw.'));
    return;
  }
  const sentence = parseSentence(applyPhrases(line, state.userMappings));
  if (!sentence) {
    box.append(el('p', {}, explainLine(line)));
    return;
  }
  const style = getComputedStyle(box);
  box.append(drawSentence(sentence, `${style.fontSize} ${style.fontFamily}`));
}

// A file of nothing but line breaks would otherwise be a million numbers
const MAX_NUMBERED = 50_000;
// Longer than this, a line is drawn or completed by nobody
const MAX_LINE = 400;

function lineHeightOf(editor: HTMLTextAreaElement): number {
  return parseFloat(getComputedStyle(editor).lineHeight) || 20;
}

function renderGutter(): void {
  const gutter = qs<HTMLDivElement>('#gutter');
  const editor = qs<HTMLTextAreaElement>('#editor');
  const count = state.source.split('\n').length;
  const numbered = Math.min(count, MAX_NUMBERED);
  for (let n = gutter.children.length; n > numbered; n--) gutter.lastElementChild!.remove();
  const more = document.createDocumentFragment();
  for (let i = gutter.children.length + 1; i <= numbered; i++) more.append(el('div', {}, String(i)));
  gutter.append(more);
  gutter.querySelector('.err')?.classList.remove('err');
  const hl = qs<HTMLDivElement>('#line-hl');
  if (state.errorLine && state.errorLine <= count) {
    gutter.children[state.errorLine - 1]?.classList.add('err');
    hl.hidden = false;
    hl.style.height = lineHeightOf(editor) + 'px';
  } else {
    hl.hidden = true;
  }
  syncEditorScroll();
}

// The gutter and the error highlight follow the textarea's scroll
function syncEditorScroll(): void {
  const editor = qs<HTMLTextAreaElement>('#editor');
  qs<HTMLDivElement>('#gutter').scrollTop = editor.scrollTop;
  const under = qs<HTMLElement>('#paint');
  under.style.transform = `translate(${-editor.scrollLeft}px, ${-editor.scrollTop}px)`;
  const hl = qs<HTMLDivElement>('#line-hl');
  if (!hl.hidden && state.errorLine) {
    const top = parseFloat(getComputedStyle(editor).paddingTop) + (state.errorLine - 1) * lineHeightOf(editor);
    hl.style.top = (top - editor.scrollTop) + 'px';
  }
}

function goToLine(line: number): void {
  const editor = qs<HTMLTextAreaElement>('#editor');
  const lines = editor.value.split('\n');
  let start = 0;
  for (let i = 0; i < line - 1 && i < lines.length; i++) start += lines[i].length + 1;
  const end = start + (lines[line - 1]?.length ?? 0);
  editor.focus();
  editor.setSelectionRange(start, end);
  // Bring the line into view, roughly centered
  editor.scrollTop = Math.max(0, (line - 1) * lineHeightOf(editor) - editor.clientHeight / 2);
}

// execCommand keeps the browser's undo history intact; setRangeText is
// the fallback where it's unavailable
function insertText(editor: HTMLTextAreaElement, text: string): void {
  if (!document.execCommand('insertText', false, text)) {
    editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, 'end');
    editor.dispatchEvent(new Event('input'));
  }
}

// Escape lets the next Tab leave the editor instead of indenting, so
// keyboard users are never trapped in it
let tabReleased = false;

function handleEditorKeys(e: KeyboardEvent): void {
  const editor = e.currentTarget as HTMLTextAreaElement;

  // The suggestion list takes the arrow and accept keys while it's open
  if (ac.open) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      moveAutocomplete(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    // With nothing picked, Enter is still a new line: the word may be finished
    if ((e.key === 'Enter' && ac.index >= 0) || e.key === 'Tab') {
      e.preventDefault();
      acceptAutocomplete(editor);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      closeAutocomplete();
      return;
    }
  }

  if (e.key === 'Escape') { tabReleased = true; return; }
  if (e.key === 'Tab' && !tabReleased && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    if (e.shiftKey) outdentLine(editor);
    else insertText(editor, '  ');
    return;
  }
  tabReleased = false;

  // Cmd/Ctrl+/ comments the current line (or every selected line) out
  if (e.key === '/' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    toggleComment(editor);
    return;
  }

  // Enter keeps the current line's indentation
  if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.isComposing) {
    const before = editor.value.slice(0, editor.selectionStart);
    const indent = before.slice(before.lastIndexOf('\n') + 1).match(/^[ \t]*/)![0];
    if (indent) {
      e.preventDefault();
      insertText(editor, '\n' + indent);
    }
  }
}

// Shift+Tab removes up to two leading spaces from the caret's line
function outdentLine(editor: HTMLTextAreaElement): void {
  const caret = editor.selectionStart;
  const lineStart = editor.value.lastIndexOf('\n', caret - 1) + 1;
  const spaces = editor.value.slice(lineStart, lineStart + 2).match(/^ */)![0].length;
  if (!spaces) return;
  editor.setSelectionRange(lineStart, lineStart + spaces);
  if (!document.execCommand('delete')) {
    editor.setRangeText('');
    editor.dispatchEvent(new Event('input'));
  }
  const back = Math.max(lineStart, caret - spaces);
  editor.setSelectionRange(back, back);
}

// Adds `note: ` after the indentation of every selected line, or removes
// it when they all have one already
function toggleComment(editor: HTMLTextAreaElement): void {
  const value = editor.value;
  const selStart = editor.selectionStart;
  const selEnd = editor.selectionEnd;
  const start = value.lastIndexOf('\n', selStart - 1) + 1;
  let end = value.indexOf('\n', Math.max(selEnd - 1, selStart));
  if (end === -1) end = value.length;
  const lines = value.slice(start, end).split('\n');
  const allNotes = lines.every(l => l.trim() === '' || /^\s*note:/i.test(l));
  const changed = lines.map(l => {
    if (allNotes) return l.replace(/^(\s*)note:\s?/i, '$1');
    if (l.trim() === '') return l;
    return l.replace(/^(\s*)/, '$1note: ');
  });
  editor.setSelectionRange(start, end);
  insertText(editor, changed.join('\n'));
  editor.setSelectionRange(start, start + changed.join('\n').length);
}

// Puts another program in the editor. Your own work, if that is what it
// replaces, stays reachable as "Your previous program".
function setSource(code: string): void {
  const before = state.fromLink ? readStorage(SOURCE_KEY) : state.source;
  if (isOwnWork(before) && before !== code) writeStorage(PREVIOUS_KEY, before);
  state.fromLink = false;
  state.source = code;
  const editor = qs<HTMLTextAreaElement>('#editor');
  editor.value = code;
  editor.setSelectionRange(0, 0);
  editor.scrollTop = 0;
  state.errorLine = null;
  paint();
  renderGutter();
  saveSource(false);
  renderCode();
  renderDiagram();
  qs<HTMLElement>('#link-note').hidden = true;
}

// Only ask before replacing when the editor holds the user's own work
function confirmReplace(what: string): boolean {
  return state.fromLink || !isOwnWork(state.source) || confirm(`Replace your program with ${what}? You can get it back from Programs.`);
}

// Suggestions as you type: the language's phrases, then names from the program

interface Suggestion { text: string; hint: string; start: number; }

const ac = { open: false, items: [] as Suggestion[], index: 0 };

// Width of the text before the caret, in the editor's own type
function widthOf(text: string): number {
  const ruler = qs<HTMLElement>('#ruler');
  ruler.textContent = text;
  return ruler.getBoundingClientRect().width;
}

// Names the user has defined (anything that isn't a language word)
function namesInSource(exclude: string): string[] {
  const seen = new Set<string>();
  for (const w of state.source.match(/[A-Za-z_][A-Za-z0-9_]+/g) ?? []) {
    if (w !== exclude && !KEYWORD_WORDS.has(w.toLowerCase())) seen.add(w);
  }
  return [...seen];
}

function updateAutocomplete(): void {
  const editor = qs<HTMLTextAreaElement>('#editor');
  const caret = editor.selectionStart;
  if (caret !== editor.selectionEnd) return closeAutocomplete();
  const lineStart = editor.value.lastIndexOf('\n', caret - 1) + 1;
  const before = editor.value.slice(lineStart, caret);
  if (before.length > MAX_LINE) return closeAutocomplete();
  const after = editor.value[caret];
  if (after && /[A-Za-z0-9_]/.test(after)) return closeAutocomplete();
  if (insideTextOrNote(before)) return closeAutocomplete();
  // The run of words ending at the caret — a phrase can be several
  const m = /((?:[A-Za-z_][A-Za-z0-9_]* )*[A-Za-z_][A-Za-z0-9_]*)$/.exec(before);
  if (!m) return closeAutocomplete();
  const words = m[1].split(' ');

  const items: Suggestion[] = [];
  const seen = new Set<string>();
  let finished = false; // what's typed is already a whole phrase or name
  // Longest prefix first: "square r" beats "r"
  for (let k = Math.min(words.length, 4); k >= 1; k--) {
    const prefix = words.slice(-k).join(' ');
    if (k === 1 && prefix.length < 2) break;
    const start = caret - prefix.length;
    const lower = prefix.toLowerCase();
    if (KEYWORDS.some(kw => kw.phrase.toLowerCase() === lower)) finished = true;
    for (const kw of KEYWORDS) {
      if (kw.phrase.length > prefix.length && kw.phrase.toLowerCase().startsWith(lower) && !seen.has(kw.phrase)) {
        seen.add(kw.phrase);
        items.push({ text: kw.phrase, hint: kw.hint, start });
      }
    }
    if (k === 1) {
      for (const name of namesInSource(prefix)) {
        if (name.toLowerCase().startsWith(lower) && !seen.has(name)) {
          seen.add(name);
          items.push({ text: name, hint: 'name in this program', start });
        }
      }
      if (new RegExp(`\\b${prefix}\\b`).test(state.source.slice(0, caret - prefix.length) + ' ' + state.source.slice(caret))) finished = true;
    }
  }
  if (items.length === 0) return closeAutocomplete();

  ac.items = items.slice(0, 8);
  ac.index = finished ? -1 : 0;
  ac.open = true;
  renderAutocomplete();

  // Sit under the caret
  const list = qs<HTMLDivElement>('#autocomplete');
  const lineIdx = editor.value.slice(0, caret).split('\n').length - 1;
  const padTop = parseFloat(getComputedStyle(editor).paddingTop);
  const padLeft = parseFloat(getComputedStyle(editor).paddingLeft);
  let top = padTop + (lineIdx + 1) * lineHeightOf(editor) - editor.scrollTop;
  // above the line if there is no room under it, and never over what is being typed
  list.style.maxHeight = '';
  const under = editor.clientHeight - top, over = top - lineHeightOf(editor) - 2;
  if (list.offsetHeight > under) {
    if (over > under) {
      list.style.maxHeight = Math.min(list.offsetHeight, over) + 'px';
      top = over - list.offsetHeight;
    } else {
      list.style.maxHeight = under + 'px';
    }
  }
  const left = padLeft + widthOf(before) - editor.scrollLeft;
  const maxLeft = Math.max(0, editor.clientWidth - list.offsetWidth - 4);
  list.style.top = top + 'px';
  list.style.left = Math.min(left, maxLeft) + 'px';
}

function renderAutocomplete(): void {
  const list = qs<HTMLDivElement>('#autocomplete');
  const editor = qs<HTMLTextAreaElement>('#editor');
  list.textContent = '';
  ac.items.forEach((s, i) => {
    const row = el('div', {
      class: 'ac-item' + (i === ac.index ? ' active' : ''),
      role: 'option',
      id: 'ac-' + i,
      'aria-selected': String(i === ac.index),
    }, el('span', { class: 'ac-text' }, s.text), el('span', { class: 'ac-hint' }, s.hint));
    // mousedown, so the editor keeps focus
    row.addEventListener('mousedown', (e) => {
      e.preventDefault();
      ac.index = i;
      acceptAutocomplete(editor);
    });
    list.append(row);
  });
  list.hidden = false;
  editor.setAttribute('aria-expanded', 'true');
  if (ac.index >= 0) editor.setAttribute('aria-activedescendant', 'ac-' + ac.index);
  else editor.removeAttribute('aria-activedescendant');
}

function moveAutocomplete(delta: number): void {
  ac.index = ac.index < 0 ? (delta > 0 ? 0 : ac.items.length - 1) : (ac.index + delta + ac.items.length) % ac.items.length;
  renderAutocomplete();
  qs<HTMLDivElement>('#autocomplete').querySelector('.active')?.scrollIntoView({ block: 'nearest' });
}

function acceptAutocomplete(editor: HTMLTextAreaElement): void {
  const s = ac.items[Math.max(ac.index, 0)];
  closeAutocomplete();
  if (!s) return;
  editor.setSelectionRange(s.start, editor.selectionEnd);
  insertText(editor, s.text + ' ');
}

function closeAutocomplete(): void {
  if (!ac.open) return;
  ac.open = false;
  ac.items = [];
  qs<HTMLDivElement>('#autocomplete').hidden = true;
  const editor = qs<HTMLTextAreaElement>('#editor');
  editor.setAttribute('aria-expanded', 'false');
  editor.removeAttribute('aria-activedescendant');
}

// Share, download, open

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// Safari only lets a page copy inside the tap itself, so text that is still being made goes in as a promise
async function copyLater(text: Promise<string>): Promise<boolean> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then(t => new Blob([t], { type: 'text/plain' })) })]);
    return true;
  } catch {
    return copyText(await text);
  }
}

async function share(): Promise<void> {
  const link = encodeShareHash(state.source).then(hash => location.origin + location.pathname + hash);
  const copied = copyLater(link);
  const url = await link;
  const hash = url.slice(url.indexOf('#'));
  history.replaceState(null, '', hash);
  const dialog = qs<HTMLDialogElement>('#share-dialog');
  const input = qs<HTMLInputElement>('#share-url');
  const status = qs<HTMLElement>('#share-status');
  input.value = url;
  status.textContent = (await copied) ? 'Copied to your clipboard.' : '';
  dialog.showModal();
  if (!FINGERS.matches) input.select();
}

function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// The desktop app saves programs as .txt, so that's what we hand out
function downloadProgram(): void {
  downloadText('program.txt', state.source);
  flash('#save-status', 'Saved as program.txt');
}

async function openFile(file: File): Promise<void> {
  if (file.size > 1_000_000) {
    alert('That file is bigger than 1 MB, so it is probably not a program.');
    return;
  }
  const text = await file.text();
  if (!confirmReplace(`"${file.name}"`)) return;
  setSource(text);
  flash('#save-status', `Opened ${file.name}`);
  run();
}

// Theme — same localStorage key and attribute as the rest of the site

function isLight(): boolean {
  return document.documentElement.getAttribute('data-theme') === 'light';
}

function renderThemeButton(): void {
  const btn = qs<HTMLButtonElement>('#theme-btn');
  btn.textContent = isLight() ? 'Dark' : 'Light';
  btn.setAttribute('aria-label', isLight() ? 'Switch to the dark theme' : 'Switch to the light theme');
}

function toggleTheme(): void {
  const next = isLight() ? 'dark' : 'light';
  if (next === 'light') document.documentElement.setAttribute('data-theme', 'light');
  else document.documentElement.removeAttribute('data-theme');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'light' ? '#f2f1ef' : '#181a1b');
  writeStorage(THEME_KEY, next);
  renderThemeButton();
}

// DOM helpers

function qs<T extends Element>(sel: string): T {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`Missing element: ${sel}`);
  return el;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Record<string, string>, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else e.setAttribute(k, v);
    }
  }
  for (const c of children) e.append(c);
  return e;
}

// The phrase book
function matches(m: LanguageMapping): boolean {
  if (state.filterCategory !== 'all' && m.category !== state.filterCategory) return false;
  const q = state.searchText.trim().toLowerCase();
  return !q || [m.customSyntax, m.equivalentSyntax, m.description].some(t => t.toLowerCase().includes(q));
}

function phraseTable(title: string, rows: LanguageMapping[]): HTMLElement {
  const table = el('table', {}, el('caption', {}, title));
  const body = el('tbody', {});
  for (const m of rows) {
    const phrase = el('button', { type: 'button', class: 'phrase', title: 'Put this in the program' }, m.customSyntax);
    phrase.addEventListener('click', () => {
      const editor = qs<HTMLTextAreaElement>('#editor');
      editor.focus();
      insertText(editor, m.customSyntax);
    });
    const last = el('td', {}, m.isDefault ? m.description : '');
    if (!m.isDefault) {
      const edit = el('button', { type: 'button', class: 'link-btn', 'aria-label': `Change "${m.customSyntax}"` }, 'Change');
      edit.addEventListener('click', () => editMapping(m));
      const del = el('button', { type: 'button', class: 'link-btn', 'aria-label': `Delete "${m.customSyntax}"` }, 'Delete');
      del.addEventListener('click', () => {
        state.userMappings = state.userMappings.filter(u => u.id !== m.id);
        phrasesChanged();
      });
      last.append(edit, ' ', del);
    }
    body.append(el('tr', {}, el('th', { scope: 'row' }, phrase), el('td', {}, el('code', {}, m.equivalentSyntax)), last));
  }
  table.append(body);
  return table;
}

function renderDefinitions(): void {
  const list = qs<HTMLDivElement>('#definitions-list');
  list.textContent = '';
  const own = state.userMappings.filter(matches);
  const builtIn = state.useDefaults ? DEFAULT_MAPPINGS.filter(matches) : [];
  const total = own.length + builtIn.length;
  qs<HTMLSpanElement>('#def-count').textContent = total === 1 ? '1 phrase' : `${total} phrases`;
  qs<HTMLButtonElement>('#reset-mappings-btn').hidden = state.userMappings.length === 0;
  if (total === 0) {
    list.append(el('p', { class: 'def-empty' }, state.searchText || state.filterCategory !== 'all' ? 'No phrase matches. Try fewer letters or all kinds.' : 'No phrases of your own yet. Add one above.'));
    return;
  }
  if (own.length) list.append(phraseTable('Yours', own));
  for (const [key, label] of Object.entries(CATEGORY_LABELS)) {
    const rows = builtIn.filter(m => m.category === key);
    if (rows.length) list.append(phraseTable(label, rows));
  }
}

function phrasesChanged(): void {
  saveUserMappings();
  renderDefinitions();
  renderCode();
  diagrammed = '';
  renderDiagram();
}

let editing: string | null = null;

function editMapping(m: LanguageMapping): void {
  editing = m.id;
  qs<HTMLInputElement>('#new-custom').value = m.customSyntax;
  qs<HTMLInputElement>('#new-equiv').value = m.equivalentSyntax;
  qs<HTMLSelectElement>('#new-category').value = m.category;
  qs<HTMLButtonElement>('#add-mapping-btn').textContent = 'Save';
  qs<HTMLInputElement>('#new-custom').focus();
}

function addUserMapping(): void {
  const custInput = qs<HTMLInputElement>('#new-custom');
  const equivInput = qs<HTMLInputElement>('#new-equiv');
  const msg = qs<HTMLSpanElement>('#def-add-msg');
  const cust = custInput.value.trim();
  const equiv = equivInput.value.trim();
  const cat = qs<HTMLSelectElement>('#new-category').value as MappingCategory;
  if (!cust || !equiv) {
    msg.textContent = 'Fill in both your phrase and what it means.';
    (cust ? equivInput : custInput).focus();
    return;
  }
  const mapping: LanguageMapping = {
    id: editing ?? 'user-' + Math.random().toString(36).slice(2, 10),
    customSyntax: cust,
    equivalentSyntax: equiv,
    category: cat,
    description: 'User-defined',
    isDefault: false,
  };
  // The same phrase can't mean two things: the new meaning replaces the old
  const at = state.userMappings.findIndex(u => u.id === mapping.id || u.customSyntax === cust);
  msg.textContent = at >= 0 && editing === null ? 'You had that phrase already, so its meaning was replaced.' : '';
  if (at >= 0) state.userMappings.splice(at, 1, mapping);
  else state.userMappings.push(mapping);
  state.userMappings = state.userMappings.filter(u => u === mapping || u.customSyntax !== cust);
  editing = null;
  qs<HTMLButtonElement>('#add-mapping-btn').textContent = 'Add';
  custInput.value = '';
  equivInput.value = '';
  custInput.focus();
  phrasesChanged();
}

// The list of programs to load
const BLANK = 'task main does\n  \ndone';

function openPrograms(): void {
  const list = qs<HTMLUListElement>('#program-list');
  list.textContent = '';
  const add = (name: string, about: string, code: string, runIt: boolean) => {
    const b = el('button', { type: 'button' }, el('strong', {}, name), el('span', {}, about));
    b.addEventListener('click', () => {
      qs<HTMLDialogElement>('#programs-dialog').close();
      if (!confirmReplace(`"${name}"`)) return;
      stopRun(false);
      setSource(code);
      const editor = qs<HTMLTextAreaElement>('#editor');
      if (runIt) return run();
      qs<HTMLElement>('#output-pane').textContent = '';
      editor.focus();
      const at = code.indexOf('\n  \n');
      if (at >= 0) editor.setSelectionRange(at + 3, at + 3);
      renderDiagram();
    });
    list.append(el('li', {}, b));
  };
  const previous = readStorage(PREVIOUS_KEY);
  if (previous && previous !== state.source) {
    const lines = previous.trim().split('\n').length;
    add('Your previous program', `${lines} ${lines === 1 ? 'line' : 'lines'}, from before you opened another one.`, previous, false);
  }
  add('Blank page', 'An empty task to write in.', BLANK, false);
  for (const ex of EXAMPLES) add(ex.name, ex.about, ex.code, true);
  qs<HTMLDialogElement>('#programs-dialog').showModal();
}

// An iPhone's keyboard lies over the page instead of making it smaller. While a program is
// being typed the editor fills just the part above it (body.typing in styles.css).
function followKeyboard(): void {
  const seen = window.visualViewport;
  if (!seen || !FINGERS.matches) return;
  const editor = qs<HTMLTextAreaElement>('#editor');
  let width = 0, full = 0;
  const look = () => {
    if (seen.scale > 1.05) return;
    if (Math.round(seen.width) !== width) { width = Math.round(seen.width); full = 0; }
    full = Math.max(full, seen.height, document.documentElement.clientHeight);
    const typing = full - seen.height > 140 && document.activeElement === editor;
    const was = document.body.classList.contains('typing');
    document.body.style.setProperty('--seen', seen.height + 'px');
    document.body.style.setProperty('--seen-top', seen.offsetTop + 'px');
    document.body.classList.toggle('typing', typing);
    if (typing && !was) {
      const line = editor.value.slice(0, editor.selectionStart).split('\n').length;
      const y = line * lineHeightOf(editor);
      if (y > editor.scrollTop + editor.clientHeight - 10 || y < editor.scrollTop + 20) editor.scrollTop = Math.max(0, y - editor.clientHeight / 2);
    }
  };
  for (const type of ['resize', 'scroll']) seen.addEventListener(type, look);
  for (const type of ['focusin', 'focusout']) document.addEventListener(type, () => setTimeout(look, 60));
}

// Initial mount

const SHORTCUTS: [string, string][] = [
  [`${MOD}Enter`,     'Run the program'],
  ['Esc',             'Stop a running program'],
  [`${MOD}S`,         'Save (it also saves as you type)'],
  [`${MOD}${SHIFT}S`, 'Download it as program.txt'],
  [`${MOD}O`,         'Open a program file'],
  [`${MOD}/`,         'Turn the line into a note, or back'],
  ['Tab',             'Indent, or take the suggestion'],
  [SHIFT + 'Tab',     'Move the line back out'],
  ['Up, Down, Enter', 'Pick a suggestion'],
  ['Esc, then Tab',   'Leave the editor'],
];

async function mount(): Promise<void> {
  // A shared link carries the program in its hash
  const shared = await decodeShareHash(location.hash);
  if (shared !== null) {
    state.fromLink = shared !== readStorage(SOURCE_KEY);
    state.source = shared;
    const own = readStorage(SOURCE_KEY);
    qs<HTMLElement>('#link-note').hidden = !(state.fromLink && isOwnWork(own));
    qs<HTMLButtonElement>('#link-back').addEventListener('click', () => {
      stopRun(false);
      const mine = state.fromLink ? readStorage(SOURCE_KEY) : readStorage(PREVIOUS_KEY);
      history.replaceState(null, '', location.pathname);
      setSource(mine ?? EXAMPLES[0].code);
      run();
    });
  } else if (location.hash.length > 1) {
    pendingNote = "The program in this link couldn't be read, so this is your last saved one.";
  }

  qs<HTMLButtonElement>('#programs-btn').addEventListener('click', openPrograms);
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  }

  // Populate category dropdowns
  const catSelect = qs<HTMLSelectElement>('#category-filter');
  for (const [key, label] of Object.entries(CATEGORY_LABELS)) {
    catSelect.append(el('option', { value: key }, label));
  }
  catSelect.addEventListener('change', () => {
    state.filterCategory = catSelect.value as MappingCategory | 'all';
    renderDefinitions();
  });

  const newCatSelect = qs<HTMLSelectElement>('#new-category');
  for (const [key, label] of Object.entries(CATEGORY_LABELS)) {
    newCatSelect.append(el('option', { value: key }, label));
  }

  // Editor
  const editor = qs<HTMLTextAreaElement>('#editor');
  editor.value = state.source;
  editor.setSelectionRange(0, 0);
  // Start the diagram on the first line that does something
  const first = state.source.split('\n').findIndex(l => l.trim() && !/^\s*(task|note:)/i.test(l));
  if (first > 0) {
    const at = state.source.split('\n').slice(0, first).join('\n').length + 1;
    editor.setSelectionRange(at, at);
  }
  document.addEventListener('selectionchange', () => { if (document.activeElement === editor) renderDiagram(); });
  editor.addEventListener('input', () => {
    if (state.fromLink) keepLinked();
    // The address would bring the old program back on the next reload
    if (location.hash) history.replaceState(null, '', location.pathname);
    state.source = editor.value;
    paint();
    renderDiagram();
    renderGutter();
    queueSave();
    queueCode();
    updateAutocomplete();
  });
  editor.addEventListener('scroll', () => {
    syncEditorScroll();
    closeAutocomplete();
  });
  editor.addEventListener('keydown', handleEditorKeys);
  followKeyboard();
  editor.addEventListener('blur', closeAutocomplete);
  editor.addEventListener('click', closeAutocomplete);
  // Don't lose a pending autosave when the tab closes
  // Only when an edit is still waiting, or an old tab would undo a newer one
  window.addEventListener('pagehide', () => { if (saveTimer !== undefined) saveSource(false); });

  // Drop a .txt program onto the editor to open it
  const editorPane = qs<HTMLElement>('.editor-pane');
  editorPane.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    editorPane.classList.add('drop-target');
  });
  editorPane.addEventListener('dragleave', () => editorPane.classList.remove('drop-target'));
  editorPane.addEventListener('drop', (e) => {
    editorPane.classList.remove('drop-target');
    const file = e.dataTransfer?.files[0];
    if (!file) return;
    e.preventDefault();
    openFile(file);
  });

  qs<HTMLSpanElement>('#key-hint').textContent = `${MOD}Enter runs it`;

  // Run / stop / clear
  const runBtn = qs<HTMLButtonElement>('#run-btn');
  runBtn.addEventListener('click', () => {
    // on a phone the keyboard goes, so that what the program shows can be seen
    if (FINGERS.matches) {
      editor.blur();
      setTimeout(() => qs<HTMLElement>('.output-pane-wrap .bar').scrollIntoView({ block: 'nearest' }), 350);
    }
    run();
  });
  qs<HTMLButtonElement>('#stop-btn').addEventListener('click', () => stopRun(true));
  qs<HTMLButtonElement>('#clear-btn').addEventListener('click', () => {
    stopRun(false);
    qs<HTMLElement>('#output-pane').textContent = '';
    state.errorLine = null;
    renderGutter();
  });
  const sentence = qs<HTMLDetailsElement>('#sentence');
  sentence.open = readStorage(DIAGRAM_KEY) !== 'false';
  sentence.addEventListener('toggle', () => {
    writeStorage(DIAGRAM_KEY, String(sentence.open));
    diagrammed = '';
    renderDiagram();
  });

  // Share / download / open / shortcuts
  qs<HTMLButtonElement>('#share-btn').addEventListener('click', share);
  qs<HTMLButtonElement>('#share-copy-btn').addEventListener('click', async () => {
    const ok = await copyText(qs<HTMLInputElement>('#share-url').value);
    qs<HTMLElement>('#share-status').textContent = ok ? 'Copied to your clipboard.' : 'Select the link and copy it.';
  });
  qs<HTMLButtonElement>('#download-btn').addEventListener('click', downloadProgram);
  const fileInput = qs<HTMLInputElement>('#file-input');
  qs<HTMLButtonElement>('#upload-btn').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) openFile(file);
  });
  const keysList = qs<HTMLDListElement>('#keys-list');
  for (const [keys, what] of SHORTCUTS) {
    keysList.append(el('dt', {}, el('kbd', {}, keys)), el('dd', {}, what));
  }
  qs<HTMLButtonElement>('#help-btn').addEventListener('click', () => qs<HTMLDialogElement>('#help-dialog').showModal());

  // Theme button
  renderThemeButton();
  qs<HTMLButtonElement>('#theme-btn').addEventListener('click', toggleTheme);

  // Translated-code pane
  const codeToggle = qs<HTMLInputElement>('#code-toggle');
  codeToggle.addEventListener('change', () => setShowCode(codeToggle.checked));
  for (const btn of document.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    btn.addEventListener('click', () => setTarget(btn.dataset.target as Target));
  }
  qs<HTMLButtonElement>('#copy-code-btn').addEventListener('click', async () => {
    const ok = await copyText(qs<HTMLPreElement>('#code-pane-body').textContent ?? '');
    flash('#code-status', ok ? 'Copied' : "Couldn't copy");
  });
  qs<HTMLButtonElement>('#download-code-btn').addEventListener('click', () => {
    downloadText('program.' + TARGET_EXTENSIONS[state.target], qs<HTMLPreElement>('#code-pane-body').textContent ?? '');
    flash('#code-status', 'Downloaded');
  });
  setTarget(state.target);
  setShowCode(state.showCode);

  // Defaults toggle
  const defaultsToggle = qs<HTMLInputElement>('#defaults-toggle');
  defaultsToggle.checked = state.useDefaults;
  defaultsToggle.addEventListener('change', () => {
    state.useDefaults = defaultsToggle.checked;
    saveUseDefaults();
    renderDefinitions();
  });

  // Reset button
  qs<HTMLButtonElement>('#reset-mappings-btn').addEventListener('click', () => {
    if (!confirm('Delete all your own phrases?')) return;
    state.userMappings = [];
    state.useDefaults = true;
    saveUseDefaults();
    defaultsToggle.checked = true;
    phrasesChanged();
  });

  // Add mapping (a form, so Enter in either field adds it too)
  qs<HTMLFormElement>('#def-add').addEventListener('submit', (e) => {
    e.preventDefault();
    addUserMapping();
  });

  // Search
  const searchInput = qs<HTMLInputElement>('#search-input');
  searchInput.addEventListener('input', () => {
    state.searchText = searchInput.value;
    renderDefinitions();
  });

  // Keyboard: Cmd/Ctrl+Enter runs, Cmd/Ctrl+S saves, Esc stops, and so on
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.running) {
      stopRun(true);
      return;
    }
    if (!(e.metaKey || e.ctrlKey)) return;
    const key = e.key.toLowerCase();
    if (e.key === 'Enter') {
      e.preventDefault();
      run();
    } else if (key === 's' && !e.altKey) {
      e.preventDefault();
      if (e.shiftKey) downloadProgram();
      else saveSource(true);
    } else if (key === 'o' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      fileInput.click();
    }
  });

  // Pasting a different share link into the same tab loads it
  window.addEventListener('hashchange', async () => {
    const code = await decodeShareHash(location.hash);
    if (code === null) {
      if (location.hash.length > 1) {
        qs<HTMLElement>('#output-pane').append(
          el('span', { class: 'out-note' }, "The program in this link couldn't be read.\n"));
      }
      return;
    }
    if (code === state.source) return;
    if (!confirmReplace('the program from this link')) return;
    setSource(code);
    run();
  });

  renderDefinitions();
  paint();
  renderGutter();
  renderDiagram();
  run(false);
  // Line heights and the diagram are measured, so do them again in the real type
  document.fonts?.ready.then(() => { diagrammed = ''; renderDiagram(); syncEditorScroll(); });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { mount(); });
} else {
  mount();
}
