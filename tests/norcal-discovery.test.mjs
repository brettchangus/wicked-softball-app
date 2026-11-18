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

test('default discovery and team reads use the public NorCal host', async t => {
  const { fetchTeamProfile, fetchTeamStats } = await import('../netlify/functions/lib/norcal.js');
  const fixture = combinedFixture();
  const paths = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const parsed = new URL(url);
    paths.push(parsed.pathname);
    // The old host responds with a Cloudflare 403 instead of JSON.
    if (parsed.hostname !== 'norcalusasoftball.com') return new Response('Forbidden', { status:403 });
    const body = parsed.pathname.startsWith('/api/v1/Team/')
      ? { info:{ name:'Fixture Team', teamClass:'10-B' } }
      : await fixture.fetchJson(String(url));
    return Response.json(body);
  });
  const structure = await buildStructure('host-check', { myId:'ours', geocodeFn:noGeocode });
  assert.equal(structure.meta.name, 'Combined Classic');
  assert.equal(structure.meta.unreadParts, undefined);
  assert.equal(structure.brackets.length, 2);
  assert.deepEqual(structure.poolOrder, ['A', 'B']);
  assert.equal((await fetchTeamProfile('ours')).name, 'Fixture Team');
  assert.equal((await fetchTeamStats('ours', { throwOnError:true })).season, '0-0');
  assert.ok(paths.some(path => path.includes('poolDisplay')));
  assert.ok(paths.some(path => path.includes('Round/bracket')));
});
