import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStructure } from '../netlify/functions/lib/norcal.js';
import { combinedFixture, noGeocode } from './fixtures/norcal.mjs';

async function build(id, fixture) {
  const s=await buildStructure(id,{myId:'ours',agePrefix:'10',geocodeFn:noGeocode,...fixture});
  s.meta.provider='norcal'; s.meta.providerTeamId='ours'; return s;
}

test('optional bracket fetch failure preserves the remaining structure', async () => {
  const s=await build('partial-bracket',combinedFixture({failSilver:true}));
  assert.equal(s.brackets.length,2); assert.ok(s.brackets[0].frame); assert.equal(s.brackets[1].frame,undefined);
  assert.deepEqual(s.meta.unreadParts,['bracket silver-r']);
  assert.equal((await build('complete',combinedFixture())).meta.unreadParts,undefined);
});
