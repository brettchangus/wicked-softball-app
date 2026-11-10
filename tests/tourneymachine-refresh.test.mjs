import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTourneyMachineHtml, buildTourneyMachineStructureFromParsed, normalizeTourneyMachineIds, reconcileTourneyMachineStructure } from '../netlify/functions/lib/tourneymachine.js';
import { TM_REF, divisionHtml, scheduleRow } from './fixtures/tourneymachine.mjs';
const build = html => {
  const parsed = normalizeTourneyMachineIds(parseTourneyMachineHtml(html,TM_REF),TM_REF.providerTeamId,'canonical');
  return buildTourneyMachineStructureFromParsed(TM_REF,parsed,{canonicalTeamId:'canonical',fetchTeamStatsFn:async()=>null});
};
test('reads every official pool without treating pool-local ranks as global ranks', async () => {
  const table = (pool, ids) => `<table class="tournamentResultsTable"><tr><td>Pool ${pool}</td></tr></table><table class="tournamentResultsTable"><tr><th>Team</th></tr>${ids.map(id=>`<tr><td><a href="Team.aspx?IDTeam=${id}">${id}</a></td><td>1</td><td>0</td><td>0</td></tr>`).join('')}</table>`;
  const html = table('A',['fixture-source','a']) + table('B',['b','c']) + '<table>' + scheduleRow({no:'P1'}) + scheduleRow({no:'P2',top:['b','B'],bot:['c','C']}) + '</table>';
  const parsed = parseTourneyMachineHtml(html,TM_REF); assert.equal(parsed.standings.length,4);
  const s = await build(html); assert.deepEqual(s.poolOrder,['A','B']);
  assert.equal(s.pools.B.games.length,1); assert.equal(s.pools.B.teams.length,2); assert.equal(s.pools.A.authoritativeStandings,false);
});
test('refresh accepts time/field updates and new games, preserving feed edges after assignment', async () => {
  const previous = await build(divisionHtml());
  const next = await build(divisionHtml({assigned:true,extra:`<table>${scheduleRow({no:'P4'})}</table>`}).replaceAll('9:30 AM','10:00 AM').replaceAll('North','South'));
  const { applied, structure:refreshed } = reconcileTourneyMachineStructure(previous,next);
  assert.equal(applied,true); assert.equal(refreshed.pools.A.games.length,4); assert.match(refreshed.pools.A.games[0].time,/T10:00/);
  assert.equal(refreshed.pools.A.games[0].field,'South'); assert.equal(refreshed.brackets[0].frame.find(g=>g.gameNo===1).topSeed,3);
});
test('changed participants or a reused game number apply once a second page shows them', async () => {
  const previous = await build(divisionHtml());
  const key = previous.pools.A.games[0].key;
  const next = () => { const s = structuredClone(previous); s.pools.A.games[0].aid = 'someone-else'; return s; };
  const first = reconcileTourneyMachineStructure(previous,next(),'T1');
  assert.equal(first.applied,false); assert.deepEqual(first.changes.replaced,[key]);
  assert.deepEqual(first.structure.pools,previous.pools);
  assert.equal(first.structure.meta.pendingScheduleChange.firstSeenAt,'T1');
  const second = reconcileTourneyMachineStructure(first.structure,next(),'T2');
  assert.equal(second.applied,true); assert.equal(second.structure.pools.A.games[0].aid,'someone-else');
  assert.equal(second.structure.meta.pendingScheduleChange,undefined);
  const swapped = structuredClone(previous); swapped.pools.A.games[0] = {...previous.pools.A.games[0],sourceGameId:'replacement'};
  assert.deepEqual(reconcileTourneyMachineStructure(previous,swapped).changes.replaced,[key]);
});

test('a partial page is not applied unless the next page shows the same removal',async()=>{
  const previous=await build(divisionHtml());
  const first=reconcileTourneyMachineStructure(previous,await build(divisionHtml({omit:'P2'})),'T1');
  assert.equal(first.applied,false); assert.deepEqual(first.structure.pools,previous.pools);
  assert.deepEqual(first.changes.removed,[previous.pools.A.games[1].key]);
  const restored=reconcileTourneyMachineStructure(first.structure,await build(divisionHtml()),'T2');
  assert.equal(restored.applied,true); assert.equal(restored.unconfirmed.firstSeenAt,'T1');
  assert.equal(restored.structure.pools.A.games.length,previous.pools.A.games.length);
  const confirmed=reconcileTourneyMachineStructure(first.structure,await build(divisionHtml({omit:'P2'})),'T2');
  assert.equal(confirmed.applied,true); assert.equal(confirmed.structure.pools.A.games.length,previous.pools.A.games.length-1);
});

test('full provider rebuild preserves verified feeds, and incomplete fresh graphs cannot award medals', async t => {
  const {buildProviderStructure}=await import('../netlify/functions/lib/providers.js');
  const {tourneyMachinePlacement}=await import('../netlify/functions/lib/tm-placement.js');
  const previous=await build(divisionHtml());
  const html=divisionHtml().replaceAll('Bracket Winner B3','Assigned team').replaceAll('Bracket Winner B4','Assigned opponent');
  t.mock.method(globalThis,'fetch',async url=>String(url).includes('tourneymachine.com') ? new Response(html) : new Response('',{status:404}));
  const team={key:'test',norcalTeamId:'canonical'};
  const unknown=await buildProviderStructure(TM_REF.key,team,{providerTeamId:TM_REF.providerTeamId});
  assert.equal(unknown.brackets[0].topologyKnown,false);
  assert.deepEqual(unknown.brackets[0].placementGames,{});
  const semifinal=unknown.brackets[0].frame.find(g=>g.gameNo===3);
  const result={...semifinal,topId:'canonical',botId:'other',topScore:5,botScore:1,status:'completed'};
  assert.equal(tourneyMachinePlacement(unknown.brackets,[result],'canonical'),null);
  const rebuilt=await buildProviderStructure(TM_REF.key,team,{providerTeamId:TM_REF.providerTeamId,previousStructure:previous});
  assert.equal(rebuilt.brackets[0].topologyKnown,true);
  assert.equal(rebuilt.brackets[0].frame.find(g=>g.gameNo===5).topGame,3);
  assert.equal(tourneyMachinePlacement(rebuilt.brackets,[result],'canonical'),null);
});

test('refresh fills coordinates into a stored venue that predates complex parsing', async () => {
  const previous = await build(divisionHtml());
  const withCoords = await build(divisionHtml());
  withCoords.meta.venue = { ...withCoords.meta.venue, lat:1.28, lon:-2.35 };
  assert.equal(reconcileTourneyMachineStructure(previous, withCoords).structure.meta.venue.lat, 1.28);
  const stored = structuredClone(withCoords); stored.meta.venue.lat = 1; stored.meta.venue.lon = 2;
  assert.equal(reconcileTourneyMachineStructure(stored, withCoords).structure.meta.venue.lat, 1);
});
