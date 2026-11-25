// The browser TypeScript in src/ is built into committed JavaScript under assets/ (see
// scripts/build-frontend.mjs). Fail when an edit to the .ts wasn't rebuilt, and check the page
// still loads the built game.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ENTRIES, staleOutputs } from '../scripts/build-frontend.mjs';

test('every built frontend file matches its TypeScript source', () => {
  assert.deepEqual(staleOutputs(), [], 'run: node scripts/build-frontend.mjs');
});

test('the built files are plain JavaScript a browser can parse', () => {
  for (const { output } of ENTRIES) {
    const code = fs.readFileSync(new URL(`../${output}`, import.meta.url), 'utf8');
    assert.doesNotThrow(() => new vm.Script(code, { filename:output }), output);
  }
});

test('the page loads the game script and styles, and no longer carries the game inline', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<link rel="stylesheet" href="\/assets\/minigame\.css">/);
  assert.match(html, /<script src="\/assets\/minigame\.js"><\/script>/);
  assert.doesNotMatch(html, /id="mgOverlay"/);
  assert.doesNotMatch(html, /==== MINI GAME ====/);
  // The banner can show before minigame.js has loaded, so a tap must not call a missing function.
  assert.match(html, /id="mgPromoBar"[^>]*onclick="window\.openMiniGame\?\.\(\)"/);
});
