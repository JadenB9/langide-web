// The reader's own phrases, swapped for the language's before a program runs.
// Text in quotes and notes are left alone. A phrase holding NAME or VALUE
// matches a whole line: "let NAME = VALUE" -> "number NAME is VALUE".

import type { LanguageMapping } from './mappings';

const PROTECTED = /"[^"\n]*"|(?<![A-Za-z0-9_])quotes(?![A-Za-z0-9_])[\s\S]*?(?:ends quote|$)|(?<![A-Za-z0-9_])(?:note|comment|remark):[^\n]*/gi;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isPattern = (m: LanguageMapping) => /\b(NAME|VALUE)\b/.test(m.customSyntax);

function patternOf(phrase: string): RegExp {
  const body = phrase.trim().split(/\b(NAME|VALUE)\b/).map(part =>
    part === 'NAME' ? '(?<NAME>[A-Za-z_][A-Za-z0-9_]*)' :
    part === 'VALUE' ? '(?<VALUE>.+?)' :
    escape(part).replace(/\s+/g, '\\s+')).join('');
  return new RegExp(`^([ \\t]*)${body}([ \\t]*)$`, 'gm');
}

export function applyPhrases(source: string, mappings: LanguageMapping[]): string {
  const longestFirst = mappings.filter(m => m.customSyntax.trim()).sort((a, b) => b.customSyntax.length - a.customSyntax.length);
  let result = source;
  for (const m of longestFirst.filter(isPattern)) {
    let re: RegExp;
    try { re = patternOf(m.customSyntax); } catch { continue; } // NAME written twice
    result = result.replace(re, (...args) => {
      const groups = args[args.length - 1] as Record<string, string>;
      const line = m.equivalentSyntax.replace(/\b(NAME|VALUE)\b/g, k => groups[k] ?? k);
      return args[1] + line + args[args.length - 4];
    });
  }
  for (const m of longestFirst.filter(m => !isPattern(m))) {
    // Whole words only, so a phrase for "hi" leaves "this" alone
    const re = new RegExp(`(?<![A-Za-z0-9_])${escape(m.customSyntax)}(?![A-Za-z0-9_])`, 'g');
    let out = '';
    let at = 0;
    const swap = (s: string) => s.replace(re, () => m.equivalentSyntax);
    for (const p of result.matchAll(PROTECTED)) {
      out += swap(result.slice(at, p.index)) + p[0];
      at = p.index + p[0].length;
    }
    result = out + swap(result.slice(at));
  }
  return result;
}
