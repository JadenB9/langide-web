// Diagrams one line of a program the way grammar class diagrams a sentence
// (Reed and Kellogg, 1877): subject and verb on a line split by an upright,
// the object after a short upright, a description after a backslash, and
// modifiers hanging below on slants. Commands have the subject "(you)".

export interface Modifier { word: string; object?: string; dashed?: boolean }
export interface Word { text: string; mods?: Modifier[]; implied?: boolean }
export interface Clause { subject: Word; verb: Word; object?: Word; complement?: Word }
export interface Sentence { clauses: Clause[]; joins: string[] }

const you = (): Word => ({ text: '(you)', implied: true });
const command = (verb: string, object?: string, mods: Modifier[] = []): Sentence =>
  ({ clauses: [{ subject: you(), verb: { text: verb, mods }, object: object ? { text: tidy(object) } : undefined }], joins: [] });

function tidy(s: string): string {
  const t = s.trim().replace(/^quotes\s+([\s\S]*?)\s*ends quote$/i, '“$1”').replace(/^"(.*)"$/, '“$1”').replace(/\s+/g, ' ');
  return t.length > 44 ? t.slice(0, 42) + '…' : t;
}

const COMPARE: [RegExp, (rest: string) => Pick<Clause, 'verb' | 'object' | 'complement'>][] = [
  [/ (?:is )?greater than or equal to /i, r => ({ verb: { text: 'is' }, complement: { text: 'at least ' + tidy(r) } })],
  [/ (?:is )?less than or equal to /i, r => ({ verb: { text: 'is' }, complement: { text: 'at most ' + tidy(r) } })],
  [/ is not equal to /i, r => ({ verb: { text: 'is', mods: [{ word: 'not' }] }, complement: { text: 'equal', mods: [{ word: 'to', object: tidy(r) }] } })],
  [/ is equal to /i, r => ({ verb: { text: 'is' }, complement: { text: 'equal', mods: [{ word: 'to', object: tidy(r) }] } })],
  [/ not equals /i, r => ({ verb: { text: 'equals', mods: [{ word: 'not' }] }, object: { text: tidy(r) } })],
  [/ equals /i, r => ({ verb: { text: 'equals' }, object: { text: tidy(r) } })],
  [/ (?:is )?greater than /i, r => ({ verb: { text: 'is' }, complement: { text: 'greater', mods: [{ word: 'than', object: tidy(r) }] } })],
  [/ (?:is )?less than /i, r => ({ verb: { text: 'is' }, complement: { text: 'less', mods: [{ word: 'than', object: tidy(r) }] } })],
  [/ (?:is )?at least /i, r => ({ verb: { text: 'is' }, complement: { text: 'at least ' + tidy(r) } })],
  [/ (?:is )?at most /i, r => ({ verb: { text: 'is' }, complement: { text: 'at most ' + tidy(r) } })],
];

function condition(text: string, lead: string): Sentence {
  const joins: string[] = [];
  const clauses = text.split(/\s+(and also|or else)\s+/i).reduce<Clause[]>((all, part, i) => {
    if (i % 2) { joins.push(part.toLowerCase().split(' ')[0]); return all; }
    for (const [re, make] of COMPARE) {
      const m = re.exec(' ' + part + ' ');
      if (!m) continue;
      const padded = ' ' + part + ' ';
      all.push({ subject: { text: tidy(padded.slice(0, m.index)) }, ...make(padded.slice(m.index + m[0].length)) });
      return all;
    }
    all.push({ subject: { text: tidy(part) }, verb: { text: 'is' }, complement: { text: 'yes' } });
    return all;
  }, []);
  const first = clauses[0];
  first.verb = { ...first.verb, mods: [{ word: lead, dashed: true }, ...(first.verb.mods ?? [])] };
  return { clauses, joins };
}

const RULES: [RegExp, (m: RegExpExecArray) => Sentence][] = [
  [/^task (\w+)(?: taking (.+?))?(?: gives ([\w ]+?))?(?: does)?$/i, m => ({
    clauses: [{
      subject: { text: m[1], mods: [{ word: 'task' }, ...(m[2] ? [{ word: 'taking', object: tidy(m[2]) }] : [])] },
      verb: { text: m[3] ? 'gives' : 'does' },
      object: { text: m[3] ? 'a ' + m[3] : 'this' },
    }], joins: [],
  })],
  [/^(number|decimal|precise decimal|truth|talking) (\w+)(?:(?: is)? (.+))?$/i, m => ({
    clauses: [{ subject: { text: m[2], mods: [{ word: 'the' }, { word: m[1].toLowerCase() }] }, verb: { text: 'is' }, complement: { text: m[3] ? tidy(m[3]) : 'not set yet' } }], joins: [],
  })],
  [/^remember (\w+)(?: as)? (.+)$/i, m => command('remember', m[1], [{ word: 'as', object: tidy(m[2]) }])],
  [/^make (\w+) be (.+)$/i, m => ({ clauses: [{ subject: you(), verb: { text: 'make' }, object: { text: m[1] }, complement: { text: 'be ' + tidy(m[2]) } }], joins: [] })],
  [/^(increase|decrease) (\w+)$/i, m => command(m[1].toLowerCase(), m[2])],
  [/^tell me (.+)$/i, m => command('tell', m[1], [{ word: '(to)', object: 'me' }])],
  [/^(show|say|display|print out|print) (.+)$/i, m => command(m[1].toLowerCase(), m[2])],
  [/^(or if|if) (.+?)(?: then)?$/i, m => condition(m[2], m[1].toLowerCase())],
  [/^(?:repeat (while|until)|keep going (while)) (.+?)(?: do)?$/i, m => {
    const s = condition(m[3], (m[1] ?? m[2]).toLowerCase());
    const lead = m[2] ? command('keep going') : command('repeat', 'this');
    return { clauses: [lead.clauses[0], ...s.clauses], joins: ['', ...s.joins] };
  }],
  [/^repeat for (\w+) from (.+?) to (.+?)(?: do)?$/i, m => command('repeat', 'this', [{ word: 'for', object: m[1] }, { word: 'from', object: tidy(m[2]) }, { word: 'to', object: tidy(m[3]) }])],
  [/^repeat (.+?) times(?: do)?$/i, m => command('repeat', 'this', [{ word: tidy(m[1]) + ' times' }])],
  [/^count from (.+?) to (.+?)(?: do)?$/i, m => command('count', undefined, [{ word: 'from', object: tidy(m[1]) }, { word: 'to', object: tidy(m[2]) }])],
  [/^loop forever(?: do)?$/i, () => command('loop', undefined, [{ word: 'forever' }])],
  [/^stop loop$/i, () => command('stop', 'loop', [])],
  [/^skip to next$/i, () => command('skip', undefined, [{ word: 'to', object: 'next' }])],
  [/^skip ahead$/i, () => command('skip', undefined, [{ word: 'ahead' }])],
  [/^give back (.+)$/i, m => command('give back', m[1])],
  [/^call (\w+)(?: with (.+))?$/i, m => command('call', m[1], m[2] ? [{ word: 'with', object: tidy(m[2]) }] : [])],
  [/^(stop) (everything)$|^(exit) (program)$/i, m => command((m[1] ?? m[3]).toLowerCase(), (m[2] ?? m[4]).toLowerCase())],
  [/^quit$/i, () => command('quit')],
  [/^ask for (\w+)$/i, m => command('ask', undefined, [{ word: 'for', object: m[1] }])],
  [/^read number into (\w+)$/i, m => command('read', 'number', [{ word: 'into', object: m[1] }])],
  [/^wait for (.+)$/i, m => command('wait', undefined, [{ word: 'for', object: tidy(m[1]) }])],
  [/^clear screen$/i, () => command('clear', 'screen')],
  [/^seed random with (.+)$/i, m => command('seed', 'random', [{ word: 'with', object: tidy(m[1]) }])],
];

// The sentence on this line, or null when it isn't a whole one
export function parseSentence(line: string): Sentence | null {
  const text = line.trim().replace(/\s+/g, ' ').replace(/[.,;]$/, '');
  for (const [re, make] of RULES) {
    const m = re.exec(text);
    if (m) return make(m);
  }
  return null;
}

// Lines that aren't sentences still get a word of explanation
export function explainLine(line: string): string {
  const t = line.trim().toLowerCase();
  if (!t) return 'Put the cursor on a line to see its sentence.';
  if (/^(note|comment|remark):/.test(t)) return 'A note to the reader. The program skips it.';
  if (t === 'done') return '“done” is the full stop. It closes the block above.';
  if (t === 'otherwise') return '“otherwise” joins on what to do when no condition held.';
  return 'Not a whole sentence yet.';
}

export function describeSentence(s: Sentence): string {
  const word = (w: Word) => [w.text, ...(w.mods ?? []).map(m => m.word + (m.object ? ' ' + m.object : ''))].join(', ');
  return s.clauses.map(c => `subject ${word(c.subject)}; verb ${word(c.verb)}` +
    (c.object ? `; object ${word(c.object)}` : '') + (c.complement ? `; description ${word(c.complement)}` : '')).join('. ');
}

const NS = 'http://www.w3.org/2000/svg';
const ANGLE = 56 * Math.PI / 180;
const PAD = 12;

export function drawSentence(s: Sentence, font: string): SVGSVGElement {
  const ctx = document.createElement('canvas').getContext('2d');
  if (ctx) ctx.font = font;
  const width = (t: string) => ctx ? ctx.measureText(t).width : t.length * 8;
  const svg = document.createElementNS(NS, 'svg');
  const line = (x1: number, y1: number, x2: number, y2: number, cls = '') => {
    const l = document.createElementNS(NS, 'path');
    l.setAttribute('d', `M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`);
    if (cls) l.setAttribute('class', cls);
    svg.append(l);
  };
  const text = (x: number, y: number, t: string, cls = '', rotate = 0) => {
    const e = document.createElementNS(NS, 'text');
    e.setAttribute('x', x.toFixed(1)); e.setAttribute('y', y.toFixed(1));
    if (cls) e.setAttribute('class', cls);
    if (rotate) e.setAttribute('transform', `rotate(${rotate} ${x.toFixed(1)} ${y.toFixed(1)})`);
    e.textContent = t;
    svg.append(e);
  };
  const base = 30;
  let bottom = base + 10;
  const slant = (m: Modifier) => {
    const len = Math.max(44, width(m.word) + 20);
    return { dx: Math.cos(ANGLE) * len, dy: Math.sin(ANGLE) * len };
  };
  const modWidth = (m: Modifier) => slant(m).dx + (m.object ? width(m.object) + 14 : 12);

  // Draws a word and what hangs from it; returns where the next one starts
  const place = (w: Word, x: number): number => {
    const mods = w.mods ?? [];
    const hang = mods.reduce((sum, m) => sum + modWidth(m), 0);
    const full = Math.max(width(w.text) + PAD * 2, hang + 8);
    text(x + PAD, base - 7, w.text, w.implied ? 'implied' : '');
    let mx = x + 8;
    for (const m of mods) {
      const { dx, dy } = slant(m);
      line(mx, base, mx + dx, base + dy, m.dashed ? 'dashed' : '');
      text(mx + 13, base + 12, m.word, '', 56);
      if (m.object) {
        line(mx + dx, base + dy, mx + dx + width(m.object) + 10, base + dy);
        text(mx + dx + 6, base + dy - 6, m.object);
      }
      bottom = Math.max(bottom, base + dy);
      mx += modWidth(m);
    }
    return x + full;
  };

  let x = 2;
  s.clauses.forEach((c, i) => {
    if (i > 0) {
      const join = s.joins[i - 1];
      const gap = Math.max(26, width(join) + 16);
      line(x, base, x + gap, base, 'dashed');
      if (join) text(x + 8, base - 7, join, 'implied');
      x += gap;
    }
    const start = x;
    x = place(c.subject, x);
    line(x, base - 24, x, base + 13);
    x = place(c.verb, x);
    if (c.object) { line(x, base - 24, x, base); x = place(c.object, x); }
    if (c.complement) { line(x - 9, base - 24, x + 2, base); x = place(c.complement, x); }
    line(start, base, x, base);
  });
  svg.setAttribute('viewBox', `0 0 ${Math.ceil(x + 4)} ${Math.ceil(bottom + 8)}`);
  svg.setAttribute('width', String(Math.ceil(x + 4)));
  svg.setAttribute('height', String(Math.ceil(bottom + 8)));
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', describeSentence(s));
  return svg;
}
