// Copies the built dist/ directory into j4den.com's frontend/public/langide/.
// Run via `npm run deploy:j4den` from the langide-web root.
//
// The site keeps the three typefaces once, in /fonts/, so this copy leaves fonts/ out and points
// there. Text files get plain line ends, whatever the checkout here uses. What the build no
// longer makes is removed from the target.

import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');

// Defaults to the sibling j4den checkout (../j4den). Pass
// `--target <dir>` to copy somewhere else, e.g. a j4den worktree:
//   node scripts/deploy-to-j4den.mjs --target ../j4den-wt/x/frontend/public/langide
const targetArg = process.argv.indexOf('--target');
const TARGETS = targetArg !== -1 && process.argv[targetArg + 1]
  ? [path.resolve(process.argv[targetArg + 1])]
  : [path.resolve(root, '..', 'j4den', 'frontend', 'public', 'langide')];

async function main() {
  if (!existsSync(dist)) {
    console.error('[deploy] dist/ not found — run `npm run build` first.');
    process.exit(1);
  }

  for (const target of TARGETS) {
    // Sanity: make sure the parent exists before we touch anything.
    const parent = path.dirname(target);
    try {
      await stat(parent);
    } catch {
      console.warn(`[deploy] skipping ${target} — parent ${parent} does not exist`);
      continue;
    }

    await mkdir(target, { recursive: true });
    const files = (await readdir(dist, { withFileTypes: true })).filter(f => f.isFile()).map(f => f.name);
    for (const name of files) {
      const text = await readFile(path.join(dist, name), 'utf8');
      await writeFile(path.join(target, name), text.replace(/\r\n/g, '\n').replaceAll('"fonts/', '"/fonts/'));
    }
    for (const name of await readdir(target)) {
      if (!files.includes(name)) await rm(path.join(target, name), { recursive: true });
    }
    console.log(`[deploy] copied dist/ → ${target}`);
  }
}

main().catch((e) => {
  console.error('[deploy] failed:', e);
  process.exit(1);
});
