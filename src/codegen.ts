// Turns a parsed program into C, Python or JavaScript — the same three
// targets as the desktop LangIDE. The output is meant to be read (and
// compiled, if you save it), so it keeps the names from the English
// source and only adds parentheses where precedence needs them.
//
// `number` variables are C ints in the runtime, so when a float lands in
// one (`number half is 7 divided by 2`) the Python and JS versions wrap
// the value in int()/Math.trunc() to keep the same answer.

import type { Program, FunctionDecl, Stmt, Expr } from './runtime';

export type Target = 'c' | 'python' | 'javascript';

export const TARGET_LABELS: Record<Target, string> = {
  c: 'C',
  python: 'Python',
  javascript: 'JavaScript',
};

export const TARGET_EXTENSIONS: Record<Target, string> = {
  c: 'c',
  python: 'py',
  javascript: 'js',
};

type Type = 'int' | 'float' | 'double' | 'bool' | 'string' | 'void';

const INDENT = '    ';

const TEXT_HELPER = `static const char* lang_text(const char* format, ...) {
    va_list a, b;
    va_start(a, format);
    va_copy(b, a);
    int size = vsnprintf(NULL, 0, format, a) + 1;
    char* out = malloc(size);
    vsnprintf(out, size, format, b);
    va_end(a);
    va_end(b);
    return out;
}

`;

const READ_HELPER = `static const char* lang_read_line(void) {
    char line[1024] = "";
    if (!fgets(line, sizeof line, stdin)) line[0] = 0;
    line[strcspn(line, "\\r\\n")] = 0;
    return strcpy(malloc(strlen(line) + 1), line);
}

`;

// Operator precedence, C-style — higher binds tighter
const PRECEDENCE: Record<string, number> = {
  '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5,
  '==': 6, '!=': 6,
  '<': 7, '>': 7, '<=': 7, '>=': 7,
  '<<': 8, '>>': 8,
  '+': 9, '-': 9,
  '*': 10, '/': 10, '%': 10,
};
const UNARY_PRECEDENCE = 11;
const POW_PRECEDENCE = 12;

export function generate(program: Program, target: Target): string {
  return new Generator(target).program(program);
}

// Names an English program may use that already mean something in the target
const RESERVED: Record<Target, Set<string>> = {
  c: new Set(('auto break case char const continue default do double else enum extern float for goto if inline int long register ' +
    'restrict return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false ' +
    'printf scanf exit abs rand srand system time sleep malloc free pow sqrt sin cos tan log floor ceil round fabs fmod').split(' ')),
  python: new Set(('False None True and as assert async await break class continue def del elif else except finally for from global if ' +
    'import in is lambda nonlocal not or pass raise return try while with yield print input int float str range max min abs round ' +
    'math sys time random').split(' ')),
  javascript: new Set(('await break case catch class const continue debugger default delete do else enum export extends false finally ' +
    'for function if implements import in instanceof interface let new null package private protected public return static super ' +
    'switch this throw true try typeof var void while with yield console prompt process Math Number').split(' ')),
};

class Generator {
  private target: Target;
  private depth = 0;
  // Declared type of every variable we've seen, so `show x` can pick a
  // printf format and int targets know when to truncate
  private types = new Map<string, Type>();
  private functions = new Map<string, FunctionDecl>();
  private globals = new Set<string>();
  private usesMath = false;
  private usesStdlib = false;   // exit(), abs()
  private usesBool = false;
  private usesMinMax = false;
  private usesString = false;   // strcmp()
  private usesText = false;     // the text-joining helper
  private usesReadLine = false;
  private usesTime = false;
  private usesSleep = false;
  private usesRandom = false;

  constructor(target: Target) { this.target = target; }

  // ─── Program ────────────────────────────────────────────────────
  program(p: Program): string {
    for (const fn of p.functions) this.functions.set(fn.name, fn);
    for (const fn of p.functions) {
      for (const param of fn.params) this.types.set(param.name, param.type as Type);
    }

    const main = p.functions.find(fn => fn.name === 'main');
    const others = p.functions.filter(fn => fn.name !== 'main');
    // Top-level declarations become globals; other top-level statements
    // run before main, which is what the runtime does too
    const globalDecls = p.statements.filter(s => s.kind === 'varDecl');
    for (const s of globalDecls) {
      if (s.kind !== 'varDecl') continue;
      this.globals.add(s.name);
      this.types.set(s.name, s.type as Type);
    }
    const topLevel = p.statements.filter(s => s.kind !== 'varDecl');

    // Functions, then the loose statements, separated by blank lines
    const parts: string[] = others.map(fn => this.function(fn));

    if (this.target === 'c') {
      let globals = '';
      for (const s of globalDecls) globals += this.statement(s);
      // Either the user's main or one made from the loose statements
      if (main) parts.push(this.function(main, topLevel));
      else if (topLevel.length) {
        parts.push(this.function({ name: 'main', line: 0, params: [], returnType: 'int', body: topLevel }));
      }
      if (globals) parts.unshift(globals);
      return this.cHeader() + this.join(parts);
    }

    if (main) parts.push(this.function(main));
    let tail = '';
    for (const s of p.statements) tail += this.statement(s);
    if (main) tail += this.target === 'python' ? 'main()\n' : 'main();\n';
    if (tail) parts.push(tail);

    let head = '';
    if (this.target === 'python') {
      if (this.usesMath) head += 'import math\n';
      if (this.usesRandom) head += 'import random\n';
      if (this.usesStdlib) head += 'import sys\n';
      if (this.usesSleep) head += 'import time\n';
    }
    return (head ? head + '\n' : '') + this.join(parts);
  }

  private join(parts: string[]): string {
    return parts.map(p => p.trimEnd()).join('\n\n') + '\n';
  }

  private cHeader(): string {
    let h = '#include <stdio.h>\n';
    if (this.usesText) h += '#include <stdarg.h>\n';
    if (this.usesStdlib || this.usesText || this.usesReadLine) h += '#include <stdlib.h>\n';
    if (this.usesString || this.usesReadLine) h += '#include <string.h>\n';
    if (this.usesTime) h += '#include <time.h>\n';
    if (this.usesSleep) h += '#include <unistd.h>\n';
    if (this.usesBool) h += '#include <stdbool.h>\n';
    if (this.usesMath) h += '#include <math.h>\n';
    h += '\n';
    if (this.usesMinMax) {
      h += '#define __lang_max(a, b) ((a) > (b) ? (a) : (b))\n';
      h += '#define __lang_min(a, b) ((a) < (b) ? (a) : (b))\n\n';
    }
    if (this.usesText) h += TEXT_HELPER;
    if (this.usesReadLine) h += READ_HELPER;
    return h;
  }

  // ─── Functions ──────────────────────────────────────────────────
  private function(fn: FunctionDecl, prelude: Stmt[] = []): string {
    const params = fn.params.map(p =>
      this.target === 'c' ? `${this.cType(p.type as Type)} ${this.name(p.name)}` : this.name(p.name));
    let out = '';
    if (this.target === 'c') {
      out += `${this.cType(fn.returnType as Type)} ${this.name(fn.name)}(${params.join(', ') || 'void'}) {\n`;
    } else if (this.target === 'python') {
      out += `def ${this.name(fn.name)}(${params.join(', ')}):\n`;
    } else {
      out += `function ${this.name(fn.name)}(${params.join(', ')}) {\n`;
    }
    this.depth++;
    let body = '';
    if (this.target === 'python') {
      const changed = this.changedGlobals(fn);
      if (changed.length) body += `${this.indent()}global ${changed.map(n => this.name(n)).join(', ')}\n`;
    }
    for (const s of prelude) body += this.statement(s);
    for (const s of fn.body) body += this.statement(s, fn);
    if (this.target === 'python' && !body) body = this.indent() + 'pass\n';
    // C's main returns 0 unless the program already returned something
    if (this.target === 'c' && fn.name === 'main' && fn.body[fn.body.length - 1]?.kind !== 'return') {
      body += this.indent() + 'return 0;\n';
    }
    this.depth--;
    out += body;
    if (this.target !== 'python') out += '}\n';
    return out;
  }

  // ─── Statements ─────────────────────────────────────────────────
  private statement(s: Stmt, fn?: FunctionDecl): string {
    const ind = this.indent();
    switch (s.kind) {
      case 'varDecl': {
        const type = s.type as Type;
        this.types.set(s.name, type);
        if (type === 'bool') this.usesBool = true;
        const value = s.init ? this.store(s.init, type) : this.defaultValue(type);
        if (this.target === 'c') return `${ind}${this.cType(type)} ${this.name(s.name)} = ${value};\n`;
        if (this.target === 'python') return `${ind}${this.name(s.name)} = ${value}\n`;
        return `${ind}let ${this.name(s.name)} = ${value};\n`;
      }
      case 'assign': {
        const value = this.store(s.value, this.types.get(s.name) ?? null);
        return `${ind}${this.name(s.name)} = ${value}${this.semi()}\n`;
      }
      case 'show':
        return ind + this.print(s.expr) + this.semi() + '\n';
      case 'if': {
        let out = '';
        s.branches.forEach((b, i) => {
          const cond = this.expr(b.cond);
          if (this.target === 'python') {
            out += `${ind}${i === 0 ? 'if' : 'elif'} ${cond}:\n` + this.block(b.body);
          } else {
            out += (i === 0 ? `${ind}if (${cond}) {\n` : ` else if (${cond}) {\n`) + this.block(b.body) + `${ind}}`;
          }
        });
        if (s.elseBody) {
          if (this.target === 'python') out += `${ind}else:\n` + this.block(s.elseBody);
          else out += ' else {\n' + this.block(s.elseBody) + `${ind}}`;
        }
        return out + (this.target === 'python' ? '' : '\n');
      }
      case 'while': {
        const cond = this.expr(s.cond);
        if (this.target === 'python') {
          return `${ind}while ${s.negated ? `not (${cond})` : cond}:\n` + this.block(s.body);
        }
        return `${ind}while (${s.negated ? `!(${cond})` : cond}) {\n` + this.block(s.body) + `${ind}}\n`;
      }
      case 'for': {
        this.types.set(s.varName, 'int');
        const name = this.name(s.varName);
        const from = this.store(s.start, 'int');
        if (this.target === 'python') {
          // range() ignores what the body does to the counter; this language doesn't
          if (this.changedIn(s.body).names.has(s.varName)) {
            return `${ind}${name} = ${this.wrap(s.start, from, PRECEDENCE['-'])} - 1\n${ind}${name}_end = ${this.expr(s.end)}\n` +
              `${ind}while ${name} + 1 < ${name}_end:\n${ind}${INDENT}${name} += 1\n` + this.block(s.body);
          }
          return `${ind}for ${name} in range(${from}, ${this.wholeEnd(s.end)}):\n` + this.block(s.body);
        }
        return this.countedLoop(ind, name, from, s.end, s.body);
      }
      case 'repeatN':
        if (this.target === 'python') {
          return `${ind}for _ in range(${this.wholeEnd(s.count)}):\n` + this.block(s.body);
        }
        return this.countedLoop(ind, '_i', '0', s.count, s.body);
      case 'loopForever':
        if (this.target === 'python') return `${ind}while True:\n` + this.block(s.body);
        return `${ind}while (${this.target === 'c' ? '1' : 'true'}) {\n` + this.block(s.body) + `${ind}}\n`;
      case 'return': {
        if (!s.value) return `${ind}return${this.semi()}\n`;
        const value = this.store(s.value, (fn?.returnType as Type) ?? null);
        return `${ind}return ${value}${this.semi()}\n`;
      }
      case 'break':    return `${ind}break${this.semi()}\n`;
      case 'continue': return `${ind}continue${this.semi()}\n`;
      case 'exit':
        this.usesStdlib = true;
        if (this.target === 'c')      return `${ind}exit(0);\n`;
        if (this.target === 'python') return `${ind}sys.exit(0)\n`;
        return `${ind}process.exit(0);\n`;
      case 'exprStmt':
        return ind + this.expr(s.expr) + this.semi() + '\n';
      case 'ask':
        return ind + this.ask(s.name) + this.semi() + '\n';
      case 'wait': {
        const n = this.expr(s.seconds);
        this.usesSleep = true;
        if (this.target === 'c') return `${ind}usleep((${n}) * 1000000);\n`;
        if (this.target === 'python') return `${ind}time.sleep(${n})\n`;
        return `${ind}Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, (${n}) * 1000);\n`;
      }
      case 'clear':
        if (this.target === 'c') { this.usesStdlib = true; return `${ind}system("clear");\n`; }
        if (this.target === 'python') return `${ind}print("\\033[H\\033[2J", end="")\n`;
        return `${ind}console.clear();\n`;
      case 'seed': {
        if (this.target === 'javascript') return `${ind}// JavaScript picks its own random seed\n`;
        this.usesRandom = true;
        const v = s.value ? this.expr(s.value) : '';
        if (this.target === 'python') return `${ind}random.seed(${v})\n`;
        this.usesStdlib = true;
        if (!v) this.usesTime = true;
        return `${ind}srand(${v || 'time(NULL)'});\n`;
      }
    }
  }

  // The end of a loop is worked out once, before the first pass. When the body could change it,
  // C and JavaScript need it put aside.
  private countedLoop(ind: string, name: string, from: string, end: Expr, body: Stmt[]): string {
    const decl = this.target === 'c' ? 'int' : 'let';
    const fixed = !this.canChange(end, body);
    const to = fixed ? this.wrap(end, this.expr(end), PRECEDENCE['<'] + 1) : `${name}_end`;
    const aside = fixed ? '' : `, ${name}_end = ${this.target === 'c' ? this.wholeEnd(end) : this.expr(end)}`;
    return `${ind}for (${decl} ${name} = ${from}${aside}; ${name} < ${to}; ${name}++) {\n` + this.block(body) + `${ind}}\n`;
  }

  // Counting up to 2.5 makes the same passes as counting up to 3
  private wholeEnd(e: Expr): string {
    const type = this.inferType(e);
    if (type !== 'float' && type !== 'double') return this.expr(e);
    this.usesMath = true;
    return `${this.target === 'python' ? 'math.' : ''}ceil(${this.expr(e)})`;
  }

  private canChange(e: Expr, body: Stmt[]): boolean {
    const { names, calls } = this.changedIn(body);
    const visit = (x: Expr): boolean => {
      if (x.kind === 'ident') return names.has(x.name) || (calls && this.globals.has(x.name));
      if (x.kind === 'binary') return visit(x.left) || visit(x.right);
      if (x.kind === 'unary') return visit(x.operand);
      return x.kind === 'call' && (!x.name.startsWith('__builtin_') || x.name === '__builtin_random' || x.args.some(visit));
    };
    return visit(e);
  }

  // The variables a loop body gives a new value, and whether it calls a task (which could change a global)
  private changedIn(body: Stmt[]): { names: Set<string>; calls: boolean } {
    const names = new Set<string>();
    let calls = false;
    const walk = (x: unknown): void => {
      if (Array.isArray(x)) return x.forEach(walk);
      if (!x || typeof x !== 'object') return;
      const node = x as { kind?: string; name?: string };
      if ((node.kind === 'assign' || node.kind === 'ask') && node.name) names.add(node.name);
      if (node.kind === 'call' && !node.name?.startsWith('__builtin_')) calls = true;
      Object.values(x).forEach(walk);
    };
    walk(body);
    return { names, calls };
  }

  private block(body: Stmt[]): string {
    this.depth++;
    let out = '';
    for (const s of body) out += this.statement(s);
    if (this.target === 'python' && !out) out = this.indent() + 'pass\n';
    this.depth--;
    return out;
  }

  private ask(source: string): string {
    const type = this.types.get(source) ?? 'int';
    const name = this.name(source);
    if (this.target === 'python') {
      if (type === 'string') return `${name} = input()`;
      if (type === 'bool') return `${name} = input().strip().lower() in ("yes", "true", "1")`;
      return `${name} = ${type === 'int' ? 'int' : 'float'}(input())`;
    }
    if (this.target === 'javascript') {
      if (type === 'string') return `${name} = prompt()`;
      if (type === 'bool') return `${name} = /^(yes|true|1)$/i.test(prompt())`;
      return type === 'int' ? `${name} = parseInt(prompt(), 10)` : `${name} = Number(prompt())`;
    }
    if (type === 'string') { this.usesReadLine = true; return `${name} = lang_read_line()`; }
    if (type === 'bool') { this.usesReadLine = true; this.usesString = true; return `${name} = strcmp(lang_read_line(), "yes") == 0`; }
    return `scanf("${type === 'int' ? '%d' : type === 'float' ? '%f' : '%lf'}", &${name})`;
  }

  // C has no + for text: the pieces of `"a" plus b` become one format string
  // and its arguments
  private cPieces(e: Expr): { format: string; args: string[] } {
    if (e.kind === 'binary' && e.op === '+' && this.inferType(e) === 'string') {
      const l = this.cPieces(e.left);
      const r = this.cPieces(e.right);
      return { format: l.format + r.format, args: [...l.args, ...r.args] };
    }
    if (e.kind === 'str') return { format: JSON.stringify(e.value).slice(1, -1).replace(/%/g, '%%'), args: [] };
    const value = this.expr(e);
    switch (this.inferType(e)) {
      case 'string': return { format: '%s', args: [value] };
      case 'float':
      case 'double': return { format: '%g', args: [value] };
      case 'bool':   return { format: '%s', args: [`${this.wrap(e, value, 15)} ? "true" : "false"`] };
      default:       return { format: '%d', args: [value] };
    }
  }

  private print(e: Expr): string {
    if (this.target === 'c' && e.kind === 'binary' && this.inferType(e) === 'string') {
      const { format, args } = this.cPieces(e);
      return `printf(${[`"${format}\\n"`, ...args].join(', ')})`;
    }
    const value = this.expr(e);
    if (this.target === 'python') return `print(${value})`;
    if (this.target === 'javascript') return `console.log(${value})`;
    switch (this.inferType(e)) {
      case 'string': return `printf("%s\\n", ${value})`;
      case 'float':
      case 'double': return `printf("%g\\n", ${value})`;
      case 'bool':   return `printf("%s\\n", ${this.wrap(e, value, 15)} ? "true" : "false")`;
      default:       return `printf("%d\\n", ${value})`;
    }
  }

  // A value going into a typed slot: ints truncate like the runtime does
  private store(e: Expr, type: Type | null): string {
    const value = this.expr(e);
    if (type !== 'int' || this.target === 'c') return value;
    const from = this.inferType(e);
    if (from === 'bool') return this.target === 'python' ? `int(${value})` : `Number(${value})`;
    if (from === 'int' || from === 'string') return value;
    return this.target === 'python' ? `int(${value})` : `Math.trunc(${value})`;
  }

  private defaultValue(type: Type): string {
    if (type === 'string') return '""';
    if (type === 'bool') return this.target === 'python' ? 'False' : 'false';
    return '0';
  }

  // ─── Expressions ────────────────────────────────────────────────
  private expr(e: Expr): string {
    switch (e.kind) {
      case 'num':   return String(e.value);
      case 'str':   return JSON.stringify(e.value);
      case 'bool':
        this.usesBool = true;
        if (this.target === 'python') return e.value ? 'True' : 'False';
        return e.value ? 'true' : 'false';
      case 'ident': return this.name(e.name);
      case 'unary':
        return '~' + this.wrap(e.operand, this.expr(e.operand), UNARY_PRECEDENCE);
      case 'binary': {
        const prec = PRECEDENCE[e.op];
        if (this.target === 'c') {
          const lt = this.inferType(e.left);
          const rt = this.inferType(e.right);
          if (e.op === '+' && (lt === 'string' || rt === 'string')) {
            this.usesText = true;
            const { format, args } = this.cPieces(e);
            return `lang_text(${[`"${format}"`, ...args].join(', ')})`;
          }
          if (lt === 'string' && rt === 'string' && prec >= 6 && prec <= 7) {
            this.usesString = true;
            return `strcmp(${this.expr(e.left)}, ${this.expr(e.right)}) ${e.op} 0`;
          }
          // 7 / 2 is 3 between C ints, and 3.5 in this language
          if (e.op === '/' && ![lt, rt].some(t => t === 'float' || t === 'double')) {
            return `(double)${this.wrap(e.left, this.expr(e.left), UNARY_PRECEDENCE)} / ${this.wrap(e.right, this.expr(e.right), prec + 1)}`;
          }
          if (e.op === '%' && [lt, rt].some(t => t === 'float' || t === 'double')) {
            this.usesMath = true;
            return `fmod(${this.expr(e.left)}, ${this.expr(e.right)})`;
          }
        }
        // true === 1 is never so in JavaScript
        const mixed = this.target === 'javascript' && (e.op === '==' || e.op === '!=') &&
          (this.inferType(e.left) === 'bool') !== (this.inferType(e.right) === 'bool');
        const left = this.wrap(e.left, this.expr(e.left), prec);
        // Right side needs parens at equal precedence too: a - (b - c)
        const right = this.wrap(e.right, this.expr(e.right), prec + 1);
        return `${this.pyStr(e, e.left, left)} ${mixed ? e.op : this.op(e.op)} ${this.pyStr(e, e.right, right)}`;
      }
      case 'call':
        return this.call(e);
    }
  }

  // Python can't add text and numbers, so `name plus 1` becomes
  // str(name) + str(1) when either side is text
  private pyStr(parent: Expr & { kind: 'binary' }, side: Expr, rendered: string): string {
    if (this.target !== 'python' || parent.op !== '+') return rendered;
    const l = this.inferType(parent.left);
    const r = this.inferType(parent.right);
    if (l !== 'string' && r !== 'string') return rendered;
    if (this.inferType(side) === 'string') return rendered;
    return `str(${rendered})`;
  }

  private op(op: string): string {
    if (this.target === 'python') {
      if (op === '&&') return 'and';
      if (op === '||') return 'or';
    }
    if (this.target === 'javascript') {
      if (op === '==') return '===';
      if (op === '!=') return '!==';
    }
    return op;
  }

  // Parenthesize `rendered` when its own precedence is looser than `min`
  private wrap(e: Expr, rendered: string, min: number): string {
    return this.precedenceOf(e) < min ? `(${rendered})` : rendered;
  }

  private precedenceOf(e: Expr): number {
    if (e.kind === 'binary') return PRECEDENCE[e.op];
    if (e.kind === 'unary') return UNARY_PRECEDENCE;
    if (e.kind === 'call' && e.name === '__builtin_pow' && this.target === 'python') return POW_PRECEDENCE;
    if (e.kind === 'num' && e.value < 0) return UNARY_PRECEDENCE;
    return 100;
  }

  private call(e: Expr & { kind: 'call' }): string {
    const args = e.args.map(a => this.expr(a));
    if (!e.name.startsWith('__builtin_')) return `${this.name(e.name)}(${args.join(', ')})`;
    const name = e.name.slice('__builtin_'.length);
    if (name === 'random') {
      this.usesRandom = true;
      if (this.target === 'c') { this.usesStdlib = true; return 'rand()'; }
      if (this.target === 'python') return 'random.randrange(2147483647)';
      return 'Math.floor(Math.random() * 2147483647)';
    }
    this.usesMath = true;

    if (name === 'pow') {
      if (this.target === 'python') {
        return `${this.wrap(e.args[0], args[0], POW_PRECEDENCE + 1)} ** ${this.wrap(e.args[1], args[1], POW_PRECEDENCE)}`;
      }
      return `${this.target === 'c' ? 'pow' : 'Math.pow'}(${args[0]}, ${args[1]})`;
    }
    if (name === 'max' || name === 'min') {
      if (this.target === 'c') { this.usesMinMax = true; return `__lang_${name}(${args[0]}, ${args[1]})`; }
      if (this.target === 'python') return `${name}(${args[0]}, ${args[1]})`;
      return `Math.${name}(${args[0]}, ${args[1]})`;
    }
    if (this.target === 'c') {
      // abs() is the int one in C (from stdlib); floats want fabs()
      if (name === 'abs' && this.inferType(e.args[0]) === 'int') {
        this.usesStdlib = true;
        return `abs(${args[0]})`;
      }
      return `${name === 'abs' ? 'fabs' : name}(${args[0]})`;
    }
    if (this.target === 'python') {
      if (name === 'abs') return `abs(${args[0]})`;
      // Python's round() sends 2.5 to 2; this language sends it to 3
      if (name === 'round') return `math.floor(${args[0]} + 0.5)`;
      return `math.${name}(${args[0]})`;
    }
    return `Math.${name}(${args[0]})`;
  }

  // Best guess at what an expression evaluates to, from literals and the
  // declared types we've seen. Decides printf formats and int truncation.
  private inferType(e: Expr): Type {
    switch (e.kind) {
      case 'num':   return Number.isInteger(e.value) ? 'int' : 'double';
      case 'str':   return 'string';
      case 'bool':  return 'bool';
      case 'ident': return this.types.get(e.name) ?? 'int';
      case 'unary': return 'int';
      case 'binary': {
        if (['==', '!=', '<', '>', '<=', '>=', '&&', '||'].includes(e.op)) return 'bool';
        const l = this.inferType(e.left);
        const r = this.inferType(e.right);
        if (e.op === '+' && (l === 'string' || r === 'string')) return 'string';
        if (e.op === '/') return 'double';
        if (l === 'double' || r === 'double') return 'double';
        if (l === 'float' || r === 'float') return 'float';
        return 'int';
      }
      case 'call': {
        if (e.name.startsWith('__builtin_')) {
          const name = e.name.slice('__builtin_'.length);
          // Rounding gives a whole number — but C's floor/ceil/round
          // still return a double
          if (name === 'random') return 'int';
          if (['floor', 'ceil', 'round'].includes(name)) return this.target === 'c' ? 'double' : 'int';
          if (name === 'abs' || name === 'max' || name === 'min') {
            return e.args.some(a => this.inferType(a) !== 'int') ? 'double' : 'int';
          }
          return 'double';
        }
        return (this.functions.get(e.name)?.returnType as Type) ?? 'int';
      }
    }
  }

  // ─── Helpers ────────────────────────────────────────────────────
  private name(n: string): string { return RESERVED[this.target].has(n) ? n + '_' : n; }

  // Python needs to be told when a function changes a global
  private changedGlobals(fn: FunctionDecl): string[] {
    const local = new Set(fn.params.map(p => p.name));
    const changed = new Set<string>();
    const walk = (body: Stmt[]) => {
      for (const s of body) {
        if (s.kind === 'varDecl') local.add(s.name);
        if (s.kind === 'for') local.add(s.varName);
        if ((s.kind === 'assign' || s.kind === 'ask') && this.globals.has(s.name)) changed.add(s.name);
        if (s.kind === 'if') { s.branches.forEach(b => walk(b.body)); if (s.elseBody) walk(s.elseBody); }
        else if ('body' in s) walk(s.body);
      }
    };
    walk(fn.body);
    return [...changed].filter(n => !local.has(n));
  }

  private cType(t: Type): string {
    if (t === 'string') return 'const char*';
    if (t === 'bool') { this.usesBool = true; return 'bool'; }
    return t;
  }

  private semi(): string { return this.target === 'python' ? '' : ';'; }
  private indent(): string { return INDENT.repeat(this.depth); }
}
