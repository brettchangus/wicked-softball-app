// Builds the browser TypeScript in src/ into the JavaScript the site serves from assets/.
//
//   node scripts/build-frontend.mjs           write every output
//   node scripts/build-frontend.mjs --check   exit 1 if any committed output is out of date
//
// This is type stripping only (Node's built-in `stripTypeScriptTypes`, no dependencies): each type
// annotation becomes whitespace, so the output keeps the source's lines and columns and needs no
// source map. Imports and bundling aren't supported, and the source may only use erasable syntax
// (src/tsconfig.json enforces that). Type-check with `npm run typecheck` in netlify/functions.
// The outputs are committed, so the site still deploys with no build step; edit the .ts, run this,
// and commit both. tests/frontend-build.test.mjs fails when they differ.
import { readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

export const ENTRIES = [
  { source:'src/minigame/minigame.ts', output:'assets/minigame.js' },
];

const root = new URL('..', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8').replace(/\r\n/g, '\n');

export function buildEntry({ source, output }) {
  const header = `// GENERATED from ${source} by scripts/build-frontend.mjs. Edit the TypeScript, then rebuild.\n`;
  return { output, code: header + stripTypeScriptTypes(read(source), { mode:'strip' }) };
}

export function staleOutputs() {
  return ENTRIES.map(buildEntry).filter(({ output, code }) => {
    try { return read(output) !== code; } catch { return true; }
  }).map(({ output }) => output);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--check')) {
    const stale = staleOutputs();
    if (stale.length) {
      console.error(`Out of date: ${stale.join(', ')}. Run: node scripts/build-frontend.mjs`);
      process.exit(1);
    }
    console.log('Frontend outputs are up to date.');
  } else {
    for (const { output, code } of ENTRIES.map(buildEntry)) {
      writeFileSync(new URL(output, root), code);
      console.log(`Wrote ${output}`);
    }
  }
}
