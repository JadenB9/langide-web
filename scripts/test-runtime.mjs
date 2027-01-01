// Tests for the langide-web runtime: canonical programs, error messages
// (text + line), every dropdown example, a few translator outputs, and
// the C / Python / JavaScript code generator (the generated programs are
// actually run with node, python3 and cc when those are installed, and
// have to print what the interpreter prints).
// Run with `npm test`.

import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { deflateRawSync } from 'node:zlib';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

// Bundle runtime.ts (and the examples) to ESM files we can import here.
const tmp = await mkdtemp(path.join(tmpdir(), 'langide-test-'));

await build({
  entryPoints: ['runtime', 'examples', 'translator', 'codegen', 'phrases', 'highlight', 'diagram', 'keywords', 'share'].map(f => path.join(root, 'src', f + '.ts')),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  outdir: tmp,
  logLevel: 'silent',
});

const { runProgram } = await import(pathToFileURL(path.join(tmp, 'runtime.js')).href);
const { EXAMPLES } = await import(pathToFileURL(path.join(tmp, 'examples.js')).href);
const { NaturalLanguageTranslator } = await import(pathToFileURL(path.join(tmp, 'translator.js')).href);
const { parseProgram } = await import(pathToFileURL(path.join(tmp, 'runtime.js')).href);
const { generate } = await import(pathToFileURL(path.join(tmp, 'codegen.js')).href);

const cases = [
  {
    name: 'hello-world',
    src: `task main does
  show quotes Hello, World ends quote
done`,
    expect: 'Hello, World',
  },
  {
    name: 'variables',
    src: `task main does
  number x is 10
  number y is 20
  number sum is x plus y
  show sum
done`,
    expect: '30',
  },
  {
    name: 'if-else',
    src: `task main does
  number age is 25
  if age greater than 18 then
    show quotes adult ends quote
  otherwise
    show quotes minor ends quote
  done
done`,
    expect: 'adult',
  },
  {
    name: 'while-loop',
    src: `task main does
  number i is 0
  repeat while i less than 3 do
    show i
    make i be i plus 1
  done
done`,
    expect: '0\n1\n2',
  },
  {
    name: 'for-loop',
    src: `task main does
  repeat for i from 0 to 3 do
    show i
  done
done`,
    expect: '0\n1\n2',
  },
  {
    name: 'repeat-n-times',
    src: `task main does
  repeat 3 times do
    show quotes hi ends quote
  done
done`,
    expect: 'hi\nhi\nhi',
  },
  {
    name: 'count-from',
    src: `task main does
  count from 0 to 3 do
    show quotes tick ends quote
  done
done`,
    expect: 'tick\ntick\ntick',
  },
  {
    name: 'function',
    src: `task add taking number a and number b gives number does
  give back a plus b
done
task main does
  number answer is call add with 5 and 10
  show answer
done`,
    expect: '15',
  },
  {
    name: 'remember-alias',
    src: `task main does
  remember score as 42
  tell me score
  display quotes done ends quote
done`,
    expect: '42\ndone',
  },
  {
    name: 'recursion',
    src: `task factorial taking number n gives number does
  if n at most 1 then
    give back 1
  otherwise
    number smaller is call factorial with n minus 1
    give back n times smaller
  done
done
task main does
  number answer is call factorial with 5
  show answer
done`,
    expect: '120',
  },
  {
    name: 'bitwise',
    src: `task main does
  number a is 12
  number b is 5
  number r is a bitwise and b
  show r
done`,
    expect: '4',
  },
  {
    name: 'sqrt-builtin',
    src: `task main does
  decimal r is square root of 16
  show r
done`,
    expect: '4',
  },
  {
    name: 'pow-builtin',
    src: `task main does
  decimal r is 2 to the power of 8
  show r
done`,
    expect: '256',
  },
  {
    name: 'abs-builtin',
    src: `task main does
  number r is absolute value of -42
  show r
done`,
    expect: '42',
  },
  {
    name: 'rounded-funcs',
    src: `task main does
  show rounded 3.7
  show rounded up 3.2
  show rounded down 3.9
done`,
    expect: '4\n4\n3',
  },
  {
    name: 'max-min-builtins',
    src: `task main does
  show maximum of 5 and 9
  show minimum of 5 and 9
  show bigger of 12 and 7
  show smaller of 12 and 7
done`,
    expect: '9\n5\n12\n7',
  },
  {
    name: 'negative-literal',
    src: `task main does
  number x is -5
  show x plus 2
  show absolute value of -42
done`,
    expect: '-3\n42',
  },
  {
    name: 'number-truncates-like-c',
    src: `task main does
  number half is 7 divided by 2
  decimal exact is 7 divided by 2
  show half
  show exact
done`,
    expect: '3\n3.5',
  },
  {
    name: 'decimal-prints-like-%g',
    src: `task main does
  decimal a is 0.1 plus 0.2
  show a
  show 1 divided by 3
done`,
    expect: '0.3\n0.333333',
  },
  {
    name: 'parentheses',
    src: `task main does
  show (2 plus 3) times 4
  show 2 plus 3 times 4
done`,
    expect: '20\n14',
  },
  {
    name: 'double-quoted-string',
    src: `task main does
  number n is 3
  print "Hi Jaden"
  show "n is " plus n
done`,
    expect: 'Hi Jaden\nn is 3',
  },
  {
    name: 'stop-everything-keeps-earlier-output',
    src: `task main does
  show quotes before ends quote
  stop everything
  show quotes after ends quote
done`,
    expect: 'before',
  },
  {
    name: 'quit-inside-loop',
    src: `task main does
  repeat for i from 0 to 10 do
    if i equals 2 then
      quit
    done
    show i
  done
done`,
    expect: '0\n1',
  },
  {
    name: 'identifier-starting-with-quotes',
    src: `task main does
  number quotesSeen is 4
  show quotesSeen
done`,
    expect: '4',
  },
  {
    name: 'globals-visible-in-tasks',
    src: `number limit is 3
task main does
  show limit
done`,
    expect: '3',
  },
  {
    name: 'loop-control',
    src: `task main does
  number i is 0
  loop forever do
    increase i
    if i equals 2 then
      skip to next
    done
    if i greater than 4 then
      stop loop
    done
    show i
  done
done`,
    expect: '1\n3\n4',
  },
  {
    name: 'or-if-chain',
    src: `task main does
  number age is 15
  if age at least 18 then
    show quotes adult ends quote
  or if age at least 13 then
    show quotes teen ends quote
  otherwise
    show quotes child ends quote
  done
done`,
    expect: 'teen',
  },
  // Errors: message substring + the line the UI should jump to
  {
    name: 'err-unknown-variable-suggests',
    src: `task main does
  number score is 1
  show scroe
done`,
    error: "Unknown variable 'scroe'. Did you mean 'score'?",
    line: 3,
  },
  {
    name: 'err-partial-output-kept',
    src: `task main does
  show quotes first ends quote
  show 1 divided by 0
done`,
    expect: 'first',
    error: 'Division by zero',
    line: 3,
  },
  {
    name: 'err-missing-done',
    src: `task main does
  repeat 3 times do
    show quotes hi ends quote
done`,
    error: "'task main' (line 1) is missing its closing 'done'",
    line: 1,
  },
  {
    name: 'err-unterminated-quote',
    src: `task main does
  show quotes hello
done`,
    error: "missing 'ends quote'",
    line: 2,
  },
  {
    name: 'err-symbol-operator',
    src: `task main does
  number x is 2 + 3
done`,
    error: "use 'plus' instead of '+'",
    line: 2,
  },
  {
    name: 'err-misspelled-command',
    src: `task main does
  shwo quotes hi ends quote
done`,
    error: "Did you mean 'show'?",
    line: 2,
  },
  {
    name: 'err-assign-without-make',
    src: `task main does
  number x is 1
  x is 5
done`,
    error: "make x be",
    line: 3,
  },
  {
    name: 'err-wrong-arg-count',
    src: `task add taking number a and number b gives number does
  give back a plus b
done
task main does
  show call add with 1
done`,
    error: "'add' takes 2 values but got 1",
    line: 5,
  },
  {
    name: 'err-runaway-recursion',
    src: `task forever taking number n gives number does
  give back call forever with n plus 1
done
task main does
  show call forever with 0
done`,
    error: 'recursion',
  },
  {
    name: 'err-no-main',
    src: `task helper does
  show quotes hi ends quote
done`,
    error: "task main does",
  },
];

cases.push(
  { name: 'and-also-stops-early', src: `task main does
  number x is 0
  if x not equals 0 and also 10 divided by x greater than 1 then
    show "big"
  otherwise
    show "fine"
  done
done`, expect: 'fine' },
  { name: 'repeat-a-sum', src: `task main does
  number n is 2
  repeat (n plus 1) times do
    show n
  done
done`, expect: '2\n2\n2' },
  { name: 'err-arithmetic-with-text', src: 'task main does\n  show "abc" minus 1\ndone', error: 'the text "abc"', line: 2 },
  { name: 'err-two-points', src: 'task main does\n  show 1.2.3\ndone', error: "'1.2.3' isn't a number", line: 2 },
  { name: 'full-stop-after-number', src: 'task main does\n  show 5.\ndone', expect: '5' },
  { name: 'text-order', src: 'task main does\n  show "ant" less than "bee"\ndone', expect: 'true' },
  { name: 'seconds-is-still-a-name', src: 'task main does\n  number seconds is 5\n  show seconds\ndone', expect: '5' },
  { name: 'err-ask-undeclared', src: 'task main does\n  ask for age\ndone', error: "no variable called 'age'", line: 2 },
);

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log((ok ? 'OK  ' : 'X   ') + name + (ok ? '' : '\n    ' + detail));
  if (ok) passed++; else failed++;
};

// Asking and waiting: the run stops, and running it again with the answer
// carries on from there
{
  const src = `task main does
  number a is 0
  talking who
  truth ok
  show random number
  ask for a
  wait for 2 seconds
  ask for who
  read number into ok
  show who plus " " plus a times 2
  show ok
done`;
  const opts = { seed: 9, answers: [], waitsDone: 0 };
  let r = runProgram(src, opts);
  const dice = r.output;
  check('ask: stops for a number', r.pause?.kind === 'ask' && r.pause.name === 'a' && r.pause.wants === 'a number' && r.line === 6, JSON.stringify(r));
  opts.answers.push('21');
  r = runProgram(src, opts);
  check('wait: stops for the clock', r.pause?.kind === 'wait' && r.pause.seconds === 2, JSON.stringify(r));
  opts.waitsDone = 1;
  r = runProgram(src, opts);
  check('ask: text next', r.pause?.wants === 'text', JSON.stringify(r));
  opts.answers.push('Jo', 'yes');
  r = runProgram(src, opts);
  check('ask: finishes with the answers', !r.pause && r.output === dice + '> 21\n> Jo\n> yes\nJo 42\ntrue\n', JSON.stringify(r));
  check('random: same seed, same number', dice === runProgram(src, { seed: 9 }).output && dice !== runProgram(src, { seed: 10 }).output);
  const cleared = runProgram('task main does\n  show 1\n  clear screen\n  show 2\ndone');
  check('clear screen', cleared.output === '2\n', cleared.output);
  // A page would drown in one message for every pass
  let clears = 0;
  runProgram('task main does\n  loop forever do\n    clear screen\n  done\ndone', { stepLimit: 300_000, onOutput: () => {}, onClear: () => { clears++; } });
  check('clear screen in a loop stays quiet', clears > 0 && clears < 50, String(clears));
  const doubling = runProgram('task main does\n  talking s is "abcdefgh"\n  loop forever do\n    make s be s plus s\n  done\ndone');
  check('text cannot grow without end', /longer than 1,000,000 characters/.test(doubling.error) && doubling.line === 4, JSON.stringify(doubling));
  const flood = runProgram('task main does\n  talking s is "abcdefgh"\n  repeat 13 times do\n    make s be s plus s\n  done\n  loop forever do\n    show s\n  done\ndone');
  check('neither can the output', /1,000,000 characters of output/.test(flood.error) && flood.output.length < 1_100_000, flood.error);
  const than = runProgram('task main does\n  number a is 5\n  show a is greater than 4\n  show a is less than 4\n  show a is at least 5\n  show a is at most 4\n  show a is greater than or equal to 6\n  show a is less than or equal to 5\ndone');
  check('"is" before greater than and the like', than.output === 'true\nfalse\ntrue\nfalse\nfalse\ntrue\n', JSON.stringify(than));
  const late = runProgram('task main does\n  remember a as call area with 2\n  show a\ndone\ntask area taking decimal r gives decimal does\n  give back 3.14 times r times r\ndone');
  check('remember a task that comes later', late.output === '12.56\n', JSON.stringify(late));

  const { encodeShareHash, decodeShareHash } = await import(pathToFileURL(path.join(tmp, 'share.js')).href);
  const program = 'task main does\n  show "h\u00e9llo"\ndone';
  check('share: there and back', await decodeShareHash(await encodeShareHash(program)) === program);
  check('share: damaged', await decodeShareHash('#code=AAAA') === null && await decodeShareHash('#code=') === null);
  const huge = deflateRawSync(Buffer.alloc(50_000_000, 97)).toString('base64url');
  const before = process.memoryUsage().rss;
  check('share: a small link that unpacks to a lot', await decodeShareHash('#code=' + huge) === null && process.memoryUsage().rss - before < 60e6);
  for (const target of ['c', 'python', 'javascript']) {
    const code = generate(parseProgram(src), target);
    check('ask/wait/random in ' + target, { c: /scanf\("%d", &a\);[\s\S]*usleep[\s\S]*who = lang_read_line/, python: /a = int\(input\(\)\)[\s\S]*time\.sleep\(2\)[\s\S]*who = input\(\)/, javascript: /a = parseInt\(prompt\(\), 10\)[\s\S]*who = prompt\(\)/ }[target].test(code), code);
  }
}
for (const c of cases) {
  const result = runProgram(c.src);
  const actual = (result.output || '').trimEnd();
  const problems = [];
  if (c.error) {
    if (result.success) problems.push('expected an error, program succeeded');
    else if (!result.error.includes(c.error)) problems.push('error was: ' + result.error);
    if (c.line !== undefined && result.line !== c.line) problems.push(`error line ${result.line}, wanted ${c.line}`);
  } else if (!result.success) {
    problems.push('error: ' + result.error);
  }
  if (c.expect !== undefined && actual !== c.expect) {
    problems.push(`expected ${JSON.stringify(c.expect)}, got ${JSON.stringify(actual)}`);
  }
  if (problems.length === 0) {
    console.log('OK  ' + c.name);
    passed++;
  } else {
    console.log('X   ' + c.name);
    for (const p of problems) console.log('    ' + p);
    failed++;
  }
}

// Every example in the dropdown has to run cleanly
for (const ex of EXAMPLES) {
  const result = runProgram(ex.code);
  if (result.success && result.output) {
    console.log('OK  example: ' + ex.name);
    passed++;
  } else {
    console.log('X   example: ' + ex.name + ' — ' + (result.error || 'no output'));
    failed++;
  }
}

// ─── Phrases, colouring, diagrams ─────────────────────────────────
{
  const load = (f) => import(pathToFileURL(path.join(tmp, f + '.js')).href);
  const { applyPhrases } = await load('phrases');
  const { highlight, insideTextOrNote } = await load('highlight');
  const { parseSentence, explainLine } = await load('diagram');
  const { KEYWORDS } = await load('keywords');
  const say = (customSyntax, equivalentSyntax) => ({ customSyntax, equivalentSyntax });
  const swap = (src, ...m) => applyPhrases(src, m);
  check('phrase: whole words', swap('hi\nthis hi', say('hi', 'show 1')) === 'show 1\nthis show 1');
  check('phrase: not inside text or notes', swap('hi "hi" quotes hi ends quote note: hi\nhi', say('hi', 'x')) === 'x "hi" quotes hi ends quote note: hi\nx');
  check('phrase: NAME and VALUE', swap('  let age = 3 plus "a = b"\nlet 3', say('let NAME = VALUE', 'number NAME is VALUE')) === '  number age is 3 plus "a = b"\nlet 3');
  check('phrase: NAME twice does not break the run', swap('a', say('NAME NAME', 'x')) === 'a');
  for (const ex of EXAMPLES) check('colour: ' + ex.name, highlight(ex.code).map(p => p.text).join('') === ex.code);
  check('colour: unfinished text', insideTextOrNote('show "wh') && insideTextOrNote('show quotes wh') && insideTextOrNote('note: do') && !insideTextOrNote('show "a" pl') && !insideTextOrNote('show quotes a ends quote '));
  const undrawn = EXAMPLES.flatMap(e => e.code.split('\n')).filter(l => l.trim() && !/^\s*(done|otherwise|note:.*)$/.test(l) && !parseSentence(l));
  check('diagram: every example line', undrawn.length === 0, undrawn.join('\n'));
  const s = parseSentence('  if age greater than 18 and also ok equals yes then');
  check('diagram: a condition', s.clauses.length === 2 && s.joins[0] === 'and' && s.clauses[0].subject.text === 'age' && s.clauses[0].complement.text === 'greater' && s.clauses[1].verb.text === 'equals', JSON.stringify(s));
  check('diagram: not a sentence', parseSentence('blah blah') === null && /full stop/.test(explainLine('done')));
  check('keywords are unique', new Set(KEYWORDS.map(k => k.phrase)).size === KEYWORDS.length);
}

// The rough C translation shown while a program doesn't parse
const translations = [
  ['repeat for i from 0 to n do', 'for (int i = 0; i < n; i = i + 1) {'],
  ['count from 1 to 5 do', 'for (int _c = 1; _c < 5; _c = _c + 1) {'],
  ['show quotes Hi there ends quote', 'print "Hi there"'],
  ['make sand be sandy plus 1', 'sand = sandy+ 1'],
];
for (const [src, want] of translations) {
  const got = new NaturalLanguageTranslator(src).translate().trim();
  if (got === want) {
    console.log('OK  translate: ' + src);
    passed++;
  } else {
    console.log('X   translate: ' + src);
    console.log(`    expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
    failed++;
  }
}

// ─── Code generator ───────────────────────────────────────────────

// Exact output for a few shapes that are easy to get wrong
const codegenCases = [
  {
    name: 'c-precedence-and-printf',
    src: `task main does
  number x is 2 plus 3 times 4
  decimal half is 7 divided by 2
  truth ok is x greater than 10 and also half less than 4
  show x
  show half
  show ok
  show quotes hi ends quote
done`,
    target: 'c',
    want: `#include <stdio.h>
#include <stdbool.h>

int main(void) {
    int x = 2 + 3 * 4;
    float half = (double)7 / 2;
    bool ok = x > 10 && half < 4;
    printf("%d\\n", x);
    printf("%g\\n", half);
    printf("%s\\n", ok ? "true" : "false");
    printf("%s\\n", "hi");
    return 0;
}
`,
  },
  {
    name: 'python-elif-not-truncate',
    src: `task sign taking number n gives number does
  if n less than 0 then
    give back -1
  or if n equals 0 then
    give back 0
  otherwise
    give back 1
  done
done

task main does
  number half is 7 divided by 2
  repeat until half equals 0 do
    make half be half minus 1
  done
  show call sign with half
done`,
    target: 'python',
    want: `def sign(n):
    if n < 0:
        return -1
    elif n == 0:
        return 0
    else:
        return 1

def main():
    half = int(7 / 2)
    while not (half == 0):
        half = half - 1
    print(sign(half))

main()
`,
  },
  {
    name: 'js-loops-and-math',
    src: `number total is 0
task main does
  repeat for i from 1 to 4 do
    make total be total plus i
  done
  repeat 2 times do
    increase total
  done
  show total times (total minus 1)
  show square root of 16 to the power of 2
  show maximum of total and 3
done`,
    target: 'javascript',
    want: `function main() {
    for (let i = 1; i < 4; i++) {
        total = total + i;
    }
    for (let _i = 0; _i < 2; _i++) {
        total = total + 1;
    }
    console.log(total * (total - 1));
    console.log(Math.pow(Math.sqrt(16), 2));
    console.log(Math.max(total, 3));
}

let total = 0;
main();
`,
  },
];

for (const c of codegenCases) {
  const got = generate(parseProgram(c.src), c.target);
  if (got === c.want) {
    console.log('OK  codegen: ' + c.name);
    passed++;
  } else {
    console.log('X   codegen: ' + c.name);
    console.log('    expected:\n' + c.want + '    got:\n' + got);
    failed++;
  }
}

// Every example, translated and actually run, prints what the
// interpreter prints. Python and C are skipped when the tool is missing.
const first = (cmds) => cmds.find(c => spawnSync(c, ['--version']).status === 0);
const PYTHON = first(['python3', 'python']);
const CC = first(['cc', 'gcc', 'clang']);
const runners = {
  javascript: (code) => {
    const lines = [];
    vm.runInNewContext(code, { console: { log: (v) => lines.push(String(v)) }, Math });
    return lines.join('\n');
  },
  python: PYTHON ? (code) => {
    const r = spawnSync(PYTHON, ['-I', '-'], { input: code, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr.trim());
    return r.stdout.replace(/\r\n/g, '\n').trimEnd();
  } : null,
  c: CC ? (code, name) => {
    const src = path.join(tmp, name + '.c');
    const bin = path.join(tmp, name);
    writeFileSync(src, code);
    const cc = spawnSync(CC, ['-o', bin, src, '-lm'], { encoding: 'utf8' });
    if (cc.status !== 0) throw new Error(cc.stderr.trim());
    return spawnSync(bin, [], { encoding: 'utf8' }).stdout.replace(/\r\n/g, '\n').trimEnd();
  } : null,
};

// Programs the examples don't cover, run in all three languages
const RUN_TOO = [
  { name: 'the end of a loop is worked out once', code: `task main does
  number n is 3
  repeat for i from 0 to n do
    increase n
    show i
  done
  repeat n times do
    increase n
  done
  show n
done` },
  { name: 'a task changes the end of a loop', code: `number n is 2
task grow does
  increase n
done
task main does
  repeat for i from 0 to n do
    call grow
  done
  show n
done` },
  { name: 'a loop changes its counter', code: `task main does
  repeat for i from 0 to 10 do
    if i modulo 3 equals 0 then
      make i be i plus 1
      skip to next
    done
    show i
  done
done` },
  { name: 'counting to a fraction', code: `task main does
  number n is 5
  repeat for i from 0 to n divided by 2 do
    show i
  done
done` },
  { name: 'yes is 1 next to a number', code: `task main does
  truth ok is yes
  number one is ok
  if ok equals 1 then
    show one
  done
done` },
  { name: 'remember keeps fractions and text', code: `task area taking decimal r gives decimal does
  give back 1.5 times r
done
task main does
  remember half as 7 divided by 2
  show half
  remember again as half
  show again
  show call area with 3
  remember a as call area with 3
  show a
  talking w is "Jo"
  remember v as w
  show v
done` },
  { name: 'remember a global that another task hides', code: `number n is 3
talking w is "Jo"
task other does
  number w is 4
  talking n is "x"
  show n
  show w
done
task main does
  call other
  remember m as n
  show m
  remember v as w
  show v
done` },
  { name: 'text joined to numbers', code: `task main does
  talking who is "Ada"
  number age is 36
  show who plus " is " plus age
  talking line is "100% " plus who
  show line
  if who equals "Ada" then
    show "same"
  done
done` },
  { name: 'whole numbers divide to fractions', code: `task main does
  number a is 7
  show a divided by 2
  number half is a divided by 2
  show half
done` },
  { name: 'names the target already uses', code: `task double taking number int gives number does
  give back int times 2
done
task main does
  number class is 4
  number range is 5
  show call double with class plus range
done` },
  { name: 'a function changes a global', code: `number total is 0
task add taking number n does
  make total be total plus n
done
task main does
  call add with 4
  call add with 5
  show total
done` },
  { name: 'rounding a half', code: `task main does
  show rounded 2.5
done` },
  { name: 'remember takes the type of its value', code: `task main does
  remember pi as 3.5
  remember who as "Jo"
  show pi
  show who
done` },
];

for (const [target, runIt] of Object.entries(runners)) {
  if (!runIt) { console.log(`--  ${target}: tool not installed, skipped`); continue; }
  for (const ex of [...EXAMPLES.filter(e => !e.interactive), ...RUN_TOO]) {
    const want = runProgram(ex.code).output.trimEnd();
    const code = generate(parseProgram(ex.code), target);
    let got;
    try {
      got = runIt(code, ex.name.replace(/[^a-z0-9]+/gi, '_'));
    } catch (e) {
      got = 'FAILED: ' + e.message;
    }
    // Python prints whole floats as 4.0 where the interpreter (like C's
    // %g) prints 4
    if (target === 'python') got = got.replace(/^(-?\d+)\.0$/gm, '$1');
    if (got === want) {
      console.log(`OK  ${target}: ${ex.name}`);
      passed++;
    } else {
      console.log(`X   ${target}: ${ex.name}`);
      console.log(`    expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
      failed++;
    }
  }
}

console.log(`\n${passed}/${passed + failed} passed`);
await rm(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
