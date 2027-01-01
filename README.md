# langide-web

The web version of [LangIDE](https://github.com/JadenB9/LangIDE), a programming
language that reads like English. Programs run in the browser, and the same
program can be read as C, Python or JavaScript. It is a static site; on j4den.com
it lives at `/langide/`.

## Quick start

```bash
npm install
npm run build         # → dist/
npm test              # runtime, code generator and translator tests
npm run deploy:j4den  # → ../j4den/frontend/public/langide/
npm run deploy:j4den -- --target <dir>   # copy somewhere else instead
```

The site has the typefaces once, in `/fonts/`, so the copy leaves `fonts/` out and
points there. Nothing else differs: whatever is changed in the site's copy has to be
changed here too, or the next copy takes it back. After a change to `styles.css`,
`theme.js`, `langide.js` or the worker, raise its `?v=` number (the worker's is in
`src/main.ts`).

Serve `dist/` from any static host (opening `index.html` straight from
disk works for everything except the worker, which some browsers refuse
on `file://`; the program then runs on the main thread instead).

## What it does

- **The language**: variables, arithmetic, `if / or if / otherwise`, every kind
  of `repeat`, `count from`, `loop forever`, tasks that call each other (or
  themselves), bitwise operations and maths. `number` behaves like a C `int`.
  Lists of values need the Mac version.
- **Asking and waiting**: `ask for age` puts a box in the output, `wait for 2
  seconds` waits, `random number` and `clear screen` work. The interpreter can't
  pause halfway, so a program that asks stops, and is run again from the top with
  the answers so far and the same random numbers.
- **Stop**: programs run in a worker, so Stop (or Esc) always works. One that
  never ends is cut off after 20 seconds, and so is one that writes more than
  10,000 lines or a million characters, or builds a text longer than that.
- **In C, Python or JavaScript**: made from the parsed program as you type. The
  tests compile and run the translation of every example with `cc` or `gcc`,
  Python and Node, and compare what they print. Python's `%` takes the sign of
  the right side, so `-7 modulo 3` is 2 there and -1 everywhere else. JavaScript
  and Python also print more digits of a fraction.
- **This line as a sentence**: the line with the cursor, drawn as a grammar
  diagram (Reed and Kellogg's kind, from 1877).
- **Errors** name the line, mark it in the editor and guess at typos.
- **Suggestions** as you type, with a hint for each phrase.
- **Share links** hold the whole program after the `#`, so nothing is uploaded.
  Opening one leaves your own program alone until you edit.
- **Programs**: the examples, a blank page, and the program you had before you
  opened another one.
- **Phrase book**: every phrase with its C, plus your own. A phrase holding NAME
  or VALUE matches a whole line: `let NAME = VALUE` can mean `number NAME is
  VALUE`. Text in quotes and notes are never changed.
- Your program, phrases and settings stay in `localStorage`. Light and dark follow
  j4den.com's shared `theme` key.

The Keys button lists the shortcuts.

## Security notes

- Every script is loaded from `'self'`: the page enforces a
  `default-src 'self'; script-src 'self'` CSP. The worker is a same-origin
  file, so it's covered by the same policy.
- The runtime does not use `eval` or `new Function`. User programs are
  parsed and walked by a hand-written interpreter, so there's no path
  from source code to JavaScript execution. The JavaScript the code pane
  shows is text, never run.
- Output, translations, suggestions and mappings are rendered with
  `textContent`, never `innerHTML`.
- Persistence uses `localStorage` only. Share links keep the program in
  the URL fragment, which browsers don't send to the server. No network
  calls.

## Structure

```
langide-web/
├── src/
│   ├── main.ts          # UI: editor, runner, code pane, autocomplete, share
│   ├── runtime.ts       # Lexer + parser + tree-walking interpreter
│   ├── phrases.ts       # Swaps the reader's own phrases in before a run
│   ├── highlight.ts     # Splits a program into pieces for colouring
│   ├── diagram.ts       # Sentence diagrams
│   ├── codegen.ts       # Parsed program → C / Python / JavaScript
│   ├── worker.ts        # Runs the program off the main thread
│   ├── translator.ts    # Old word-for-word C translation (fallback when a program doesn't parse)
│   ├── keywords.ts      # Phrases + hints for autocomplete
│   ├── share.ts         # URL-hash encode/decode for share links
│   ├── mappings.ts      # The built-in phrase book
│   └── examples.ts      # Example programs
├── public/
│   ├── index.html       # Shell HTML (CSP-compliant)
│   ├── styles.css       # Light and dark
│   ├── fonts/           # See Fonts below
│   └── theme.js         # Applies the saved theme before first paint
├── scripts/
│   ├── deploy-to-j4den.mjs
│   └── test-runtime.mjs # npm test
├── build.mjs            # esbuild bundler → dist/
├── package.json
└── tsconfig.json
```

## Fonts

J4 Sans (IBM Plex Sans, cut down and renamed), Space Grotesk and JetBrains Mono, under the
[SIL Open Font License 1.1](https://openfontlicense.org). The license is beside them.
