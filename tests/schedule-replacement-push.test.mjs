// A Tourney Machine game number reused for a different game: once the replacement applies, the
// new game is compared with nothing, not with the old game's status, so it never sends a push.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { installMemoryBlobStore } from './helpers/blob-store.mjs';
import { divisionHtml, TM_REF } from './fixtures/tourneymachine.mjs';

const stores = installMemoryBlobStore();
const sent = [];
mock.module(new URL('../netlify/functions/node_modules/web-push/src/index.js', import.meta.url).href, {
  exports:{ default:{ setVapidDetails() {}, async sendNotification(subscription, payload) { sent.push(JSON.parse(payload)); } } },
});
const { runScoreCheck } = await import('../netlify/functions/lib/scores.js');
const { readStructure, writeStructure } = await import('../netlify/functions/lib/snapshot.js');
const { parseTourneyMachineHtml, normalizeTourneyMachineIds, buildTourneyMachineStructureFromParsed } = await import('../netlify/functions/lib/tourneymachine.js');

test('a reused number that applies with a final score sends no push; a game that just ended does', async t => {
  const scope = { teamKey:'push-test', seasonKey:'fall', eventKey:'tm' };
  const context = { ...scope, scope, team:{ norcalTeamId:'canonical' }, catalog:{ defaultTeamKey:'push-test' } };
  const parsed = normalizeTourneyMachineIds(parseTourneyMachineHtml(divisionHtml(), TM_REF), TM_REF.providerTeamId, 'canonical');
  const structure = await buildTourneyMachineStructureFromParsed(TM_REF, parsed, { canonicalTeamId:'canonical', fetchTeamStatsFn:async () => null });
  await writeStructure(TM_REF.key, structure, scope);
  const [p1, p2] = structure.pools.A.games.map(g => g.key);
  if (!stores.has('push-subscriptions')) stores.set('push-subscriptions', new Map());
  stores.get('push-subscriptions').set('device', JSON.stringify({ subscription:{ endpoint:'https://push.test/device', keys:{} },
    games:[], watches:[p1, p2].map(gameKey => ({ ...scope, gameKey })) }));

  let html = divisionHtml();
  t.mock.method(globalThis, 'fetch', async () => new Response(html));
  await runScoreCheck(TM_REF.key, structure, { context });   // both games upcoming
  // P1's number now belongs to a game that has already finished; P2 has just ended.
  html = divisionHtml({ scores:{ P1:[6,1], P2:[4,3] } }).replace('id-P1', 'replacement-id');
  await runScoreCheck(TM_REF.key, await readStructure(TM_REF.key, scope), { context });   // P1 waits
  await runScoreCheck(TM_REF.key, await readStructure(TM_REF.key, scope), { context });   // P1 applies
  assert.equal((await readStructure(TM_REF.key, scope)).pools.A.games[0].sourceGameId, 'replacement-id');
  assert.deepEqual(sent.map(p => p.tag), [p2]);
});
