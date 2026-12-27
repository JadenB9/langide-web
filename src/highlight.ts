// Splits a program into pieces for colouring: the words that do something,
// quoted text, numbers and notes. Everything else stays plain.

import { KEYWORDS } from './keywords';

export type Piece = { cls: '' | 'word' | 'text' | 'num' | 'note'; text: string };

const PLAIN = new Set(['is', 'be', 'as', 'to', 'from', 'with', 'and', 'plus', 'minus', 'times', 'divided by', 'modulo']);
const phrases = KEYWORDS.map(k => k.phrase).filter(p => !PLAIN.has(p) && !p.startsWith('quotes') && p !== 'ends quote' && p !== 'note:' && p !== 'show quotes')
  .sort((a, b) => b.length - a.length).map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

const RE = new RegExp([
  '(?<note>\\b(?:note|comment|remark):[^\\n]*)',
  '(?<text>"[^"\\n]*"?|\\bquotes\\b[\\s\\S]*?(?:ends quote|$))',
  `(?<word>\\b(?:${phrases})\\b)`,
  '(?<name>[A-Za-z_][A-Za-z0-9_]*)',
  '(?<num>\\d[\\d.]*)',
].join('|'), 'gi');

export function highlight(source: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  const push = (cls: Piece['cls'], text: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.cls === cls) last.text += text;
    else out.push({ cls, text });
  };
  for (const m of source.matchAll(RE)) {
    push('', source.slice(at, m.index));
    const g = m.groups!;
    push(g.note ? 'note' : g.text ? 'text' : g.word ? 'word' : g.num ? 'num' : '', m[0]);
    at = m.index + m[0].length;
  }
  push('', source.slice(at));
  return out;
}

// Whether the end of `before` sits inside quoted text or a note, where
// suggestions would only get in the way
export function insideTextOrNote(before: string): boolean {
  const pieces = highlight(before);
  const last = pieces[pieces.length - 1];
  if (!last) return false;
  if (last.cls === 'note') return true;
  if (last.cls !== 'text') return false;
  return last.text.startsWith('"') ? last.text.length === 1 || !last.text.endsWith('"') : !/ends quote$/i.test(last.text);
}
