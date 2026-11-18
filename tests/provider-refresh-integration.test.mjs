import { seedTestSite } from './helpers/site-fixture.mjs';
const MY_ID = '101';
process.env.ADMIN_SECRET = 'test-admin-secret';
import test from 'node:test';
import assert from 'node:assert/strict';
import { installMemoryBlobStore } from './helpers/blob-store.mjs';
import { divisionHtml, scheduleRow, TM_REF } from './fixtures/tourneymachine.mjs';
const blobs = installMemoryBlobStore();
const { runScoreCheck } = await import('../netlify/functions/lib/scores.js');
const { readStructure, writeStructure, readResults, writeResults, mergeSnapshot, readScheduleLog } = await import('../netlify/functions/lib/snapshot.js');
const { parseTourneyMachineHtml, normalizeTourneyMachineIds, buildTourneyMachineStructureFromParsed } = await import('../netlify/functions/lib/tourneymachine.js');

test('score polling persists schedule additions, results, and scoped manual overrides safely', async t => {
  const scope = {teamKey:'test',seasonKey:'fall',eventKey:'ast'};
  const context = {...scope,scope,team:{norcalTeamId:'canonical'},catalog:{defaultTeamKey:'test'}};
  const parsed = normalizeTourneyMachineIds(parseTourneyMachineHtml(divisionHtml(),TM_REF),TM_REF.providerTeamId,'canonical');
  const structure = await buildTourneyMachineStructureFromParsed(TM_REF,parsed,{canonicalTeamId:'canonical',fetchTeamStatsFn:async()=>null});
  await writeStructure(TM_REF.key,structure,scope);
  const initial = await readResults(TM_REF.key,scope); initial.wicked = {season:'0-0'};
  await writeResults(TM_REF.key,initial,scope);
  let html = divisionHtml({scores:{P1:[7,2]},extra:`<table>${scheduleRow({no:'P4'})}</table>`}).replaceAll('9:30 AM','10:30 AM');
  t.mock.method(globalThis,'fetch',async address => {
    assert.match(String(address),/^https:\/\/tourneymachine.com\/Public\/Results\/Division.aspx/);
    return new Response(html);
  });
  await runScoreCheck(TM_REF.key,structure,{context});
  const saved = await readStructure(TM_REF.key,scope), results = await readResults(TM_REF.key,scope);
  assert.equal(saved.pools.A.games.length,4); assert.match(saved.pools.A.games[0].time,/T10:30/);
  const key = saved.pools.A.games[0].key;
  assert.equal(results.games[key].topScore,7);
  assert.equal(mergeSnapshot(saved,results,{[key]:{topScore:9}}).results[key].topScore,9);
  assert.deepEqual((await readResults(TM_REF.key,{...scope,eventKey:'other'})).games,{});
  const [added] = await readScheduleLog(scope);
  assert.deepEqual([added.added,added.changed,added.removed],[1,3,[]]);
  // TM reuses the scored game's number for another game. The first page only records it: the old
  // score and standings stay, and the rest of the score check keeps running.
  const {writeOverrides,readOverrides} = await import('../netlify/functions/lib/snapshot.js');
  await writeOverrides(TM_REF.key,{[key]:{topScore:8,botScore:2}},scope);
  html = divisionHtml({scores:{P1:[1,0],P2:[4,3],_records:{b:[1,0,0]}},extra:`<table>${scheduleRow({no:'P4'})}</table>`}).replaceAll('9:30 AM','10:30 AM').replace('id-P1','replacement-id');
  await runScoreCheck(TM_REF.key,saved,{context});
  const waiting = await readStructure(TM_REF.key,scope), during = await readResults(TM_REF.key,scope);
  assert.deepEqual(waiting.pools,saved.pools);
  assert.equal(waiting.meta.pendingScheduleChange.replaced,1);
  assert.equal(during.games[key].topScore,7);
  assert.equal(during.games[saved.pools.A.games[1].key].topScore,4);
  assert.deepEqual(during.standings,results.standings);
  assert.equal((await readScheduleLog(scope)).length,1);
  // The next page shows the same change: it applies, the page's score for the new game is used,
  // and the admin's override on the old game moves into the change log.
  await runScoreCheck(TM_REF.key,waiting,{context});
  const applied = await readStructure(TM_REF.key,scope), after = await readResults(TM_REF.key,scope);
  assert.equal(applied.meta.pendingScheduleChange,undefined);
  assert.equal(applied.pools.A.games[0].sourceGameId,'replacement-id');
  assert.equal(after.games[key].topScore,1);
  assert.equal((await readOverrides(TM_REF.key,scope))[key],undefined);
  const [entry] = await readScheduleLog(scope);
  assert.equal(entry.source,'score check'); assert.equal(entry.replaced.length,1);
  assert.deepEqual(entry.movedOverrides.map(m => [m.key,m.override.topScore]),[[key,8]]);
});

test('a moved override stays stored when the log entry holding it fails to save', async t => {
  const scope = {teamKey:'test',seasonKey:'fall',eventKey:'log-failure'};
  const context = {...scope,scope,team:{norcalTeamId:'canonical'},catalog:{defaultTeamKey:'test'}};
  const parsed = normalizeTourneyMachineIds(parseTourneyMachineHtml(divisionHtml(),TM_REF),TM_REF.providerTeamId,'canonical');
  const structure = await buildTourneyMachineStructureFromParsed(TM_REF,parsed,{canonicalTeamId:'canonical',fetchTeamStatsFn:async()=>null});
  await writeStructure(TM_REF.key,structure,scope);
  const {writeOverrides,readOverrides} = await import('../netlify/functions/lib/snapshot.js');
  const key = structure.pools.A.games[0].key;
  await writeOverrides(TM_REF.key,{[key]:{topScore:8,botScore:2}},scope);
  t.mock.method(globalThis,'fetch',async () => new Response(divisionHtml().replace('id-P1','replacement-id')));
  await runScoreCheck(TM_REF.key,structure,{context});   // first page: the reused number waits
  blobs.failWrites = k => k.endsWith(':log-failure:scheduleLog');
  try {
    await assert.rejects(runScoreCheck(TM_REF.key,await readStructure(TM_REF.key,scope),{context}),/write failure/);
  } finally { blobs.failWrites = null; }
  assert.equal((await readOverrides(TM_REF.key,scope))[key].topScore,8);
  // The next check confirms it again and this time moves the override into the log.
  await runScoreCheck(TM_REF.key,await readStructure(TM_REF.key,scope),{context});
  assert.equal((await readOverrides(TM_REF.key,scope))[key],undefined);
  const [entry] = await readScheduleLog(scope);
  assert.deepEqual(entry.movedOverrides.map(m => [m.key,m.override.topScore]),[[key,8]]);
});

test('an override saved while the score check moves another one is kept', async t => {
  const scope = {teamKey:'test',seasonKey:'fall',eventKey:'override-race'};
  const context = {...scope,scope,team:{norcalTeamId:'canonical'},catalog:{defaultTeamKey:'test'}};
  const parsed = normalizeTourneyMachineIds(parseTourneyMachineHtml(divisionHtml(),TM_REF),TM_REF.providerTeamId,'canonical');
  const structure = await buildTourneyMachineStructureFromParsed(TM_REF,parsed,{canonicalTeamId:'canonical',fetchTeamStatsFn:async()=>null});
  await writeStructure(TM_REF.key,structure,scope);
  const {writeOverrides,readOverrides} = await import('../netlify/functions/lib/snapshot.js');
  const [p1,p2] = structure.pools.A.games.map(g => g.key);
  await writeOverrides(TM_REF.key,{[p1]:{topScore:8,botScore:2}},scope);
  t.mock.method(globalThis,'fetch',async () => new Response(divisionHtml().replace('id-P1','replacement-id')));
  await runScoreCheck(TM_REF.key,structure,{context});   // first page: the reused number waits
  // The admin saves an override on P2 just after the confirming check has read the overrides.
  const blobKey = `v2:test:fall:override-race:overrides`;
  blobs.afterRead = (store,key) => {
    if (key !== blobKey) return;
    blobs.afterRead = null;
    blobs.get(store).set(key,JSON.stringify({...JSON.parse(blobs.get(store).get(key)),[p2]:{topScore:4,botScore:3}}));
  };
  try { await runScoreCheck(TM_REF.key,await readStructure(TM_REF.key,scope),{context}); } finally { blobs.afterRead = null; }
  const overrides = await readOverrides(TM_REF.key,scope);
  assert.equal(overrides[p1],undefined);
  assert.deepEqual(overrides[p2],{topScore:4,botScore:3});
});

test('Re-run setup that removes NorCal games re-reads finished pools, so their standings drop them', async t => {
  const priorRelay = [process.env.NORCAL_RELAY_URL, process.env.NORCAL_RELAY_SECRET];
  process.env.NORCAL_RELAY_URL = 'https://relay.example'; process.env.NORCAL_RELAY_SECRET = 'test-polling-secret';
  t.after(() => {
    for (const [i, key] of ['NORCAL_RELAY_URL', 'NORCAL_RELAY_SECRET'].entries()) {
      if (priorRelay[i] === undefined) delete process.env[key]; else process.env[key] = priorRelay[i];
    }
  });
  const admin = (await import('../netlify/functions/admin.js')).default;
  const {ensureScopedModel,readSeason,writeSeason} = await import('../netlify/functions/lib/snapshot.js');
  const {buildProviderStructure} = await import('../netlify/functions/lib/providers.js');
  const {router,pool,game,common} = await import('./fixtures/norcal.mjs');
  await seedTestSite({ norcalTeamId:MY_ID, astRegion:'South Bay' });
  const season = await readSeason('team','season');
  const eventId = '994';
  season.status = 'active'; season.featuredEventKey = 'norcal-setup-removal';
  season.events['norcal-setup-removal'] = {key:'norcal-setup-removal',providerRef:eventId,config:{}};
  await writeSeason(season);
  const scope = {teamKey:'team',seasonKey:'season',eventKey:'norcal-setup-removal'};
  const final = (key,no,top,topName,bot,botName,topScore,botScore) => ({...game(key,no,top,topName,bot,botName),gameStatus:'completed',topScore,botScore});
  let games = [final('p1',1,MY_ID,'Example Stars','b2','B Team',5,1),final('p2',2,'b2','B Team',MY_ID,'Example Stars',3,2)];
  let standings = [{teamID:MY_ID,team:'Example Stars',record:'1-1'},{teamID:'b2',team:'B Team',record:'1-1'}];
  const division = {_key:'div10',name:'10U',rounds:[{_key:'pool-r',type:'pool',name:'Pool Play',pools:[{}]}]};
  t.mock.method(globalThis,'fetch',async (url, init) => {
    assert.equal(new URL(url).hostname, 'relay.example');
    assert.equal(init.headers.Authorization, 'Bearer test-polling-secret');
    const fixture = router({'info-v3.0':common([division]),'header4EP':{name:'Fixture Classic'},'poolDisplay/false/pool-r/1/0':pool(1,games,standings)});
    return {ok:true,json:async () => fixture(String(url))};
  });
  const stored = await buildProviderStructure(eventId,{ key:'team', norcalTeamId:MY_ID });
  stored.meta.venue = {...stored.meta.venue,lat:0.1,lon:0.2};
  await writeStructure(eventId,stored,scope);
  const key = stored.poolOrder[0];
  const results = await readResults(eventId,scope);
  results.games = {p1:{topScore:5,botScore:1,status:'completed'},p2:{topScore:3,botScore:2,status:'completed'}};
  results.standings = {[key]:standings}; results.poolsDone = {[key]:true};
  await writeResults(eventId,results,scope);
  games = [games[0]];
  standings = [{teamID:MY_ID,team:'Example Stars',record:'1-0'},{teamID:'b2',team:'B Team',record:'0-1'}];
  const response = await admin(new Request('http://localhost/admin?key=test-admin-secret',{method:'POST',body:JSON.stringify({action:'runSetup',...scope,confirmRemovals:true})}));
  assert.equal((await response.json()).ok,true);
  assert.deepEqual((await readResults(eventId,scope)).standings[key].map(r => r.record),['1-0','0-1']);
});

test('a frozen schedule keeps the stored games while scores keep updating, until Re-run setup', async t => {
  const admin = (await import('../netlify/functions/admin.js')).default;
  const {ensureScopedModel,readSeason,writeSeason,writeOverrides,readOverrides} = await import('../netlify/functions/lib/snapshot.js');
  await seedTestSite({ norcalTeamId:MY_ID, astRegion:'South Bay' });
  const season = await readSeason('team','season');
  season.featuredEventKey = 'frozen-test'; season.status = 'active';
  season.events['frozen-test'] = {key:'frozen-test',providerRef:TM_REF.key,providerTeamId:TM_REF.providerTeamId,config:{}};
  await writeSeason(season);
  const scope = {teamKey:'team',seasonKey:'season',eventKey:'frozen-test'};
  const post = body => admin(new Request('http://localhost/admin?key=test-admin-secret',{method:'POST',body:JSON.stringify({...scope,...body})}));
  const state = async () => (await post({action:'getState'})).json();
  // The switch is saved on the tournament and served to the admin page.
  assert.equal((await (await post({action:'setApplyScheduleChanges',enabled:false})).json()).ok,true);
  assert.equal((await state()).config.events[TM_REF.key].applyScheduleChanges,false);

  const parsed = normalizeTourneyMachineIds(parseTourneyMachineHtml(divisionHtml(),TM_REF),TM_REF.providerTeamId,MY_ID);
  const structure = await buildTourneyMachineStructureFromParsed(TM_REF,parsed,{canonicalTeamId:MY_ID,fetchTeamStatsFn:async()=>null});
  await writeStructure(TM_REF.key,structure,scope);
  const [p1,p2] = structure.pools.A.games.map(g => g.key);
  await writeOverrides(TM_REF.key,{[p1]:{topScore:8,botScore:2}},scope);
  let html = divisionHtml({scores:{P1:[7,2]}});
  t.mock.method(globalThis,'fetch',async address => String(address).includes('tourneymachine.com') ? new Response(html) : new Response('',{status:404}));
  const context = {...scope,scope,team:{norcalTeamId:MY_ID},catalog:{defaultTeamKey:'team'},
    event:(await readSeason('team','season')).events['frozen-test']};
  await runScoreCheck(TM_REF.key,structure,{context});
  // The site moves a game, adds one and reuses P1's number. None of it applies, however many
  // checks show it: the stored games, P1's score and its override stay, and P2's score updates.
  html = divisionHtml({scores:{P1:[1,0],P2:[4,3]},extra:`<table>${scheduleRow({no:'P4'})}</table>`})
    .replaceAll('9:30 AM','10:30 AM').replace('id-P1','replacement-id');
  for (let i = 0; i < 3; i++) await runScoreCheck(TM_REF.key,await readStructure(TM_REF.key,scope),{context});
  const kept = await readStructure(TM_REF.key,scope), results = await readResults(TM_REF.key,scope);
  assert.deepEqual(kept.pools,structure.pools);
  assert.equal(kept.meta.pendingScheduleChange,undefined);
  assert.equal(results.games[p1].topScore,7); assert.equal(results.games[p2].topScore,4);
  assert.deepEqual((await readOverrides(TM_REF.key,scope))[p1],{topScore:8,botScore:2});
  assert.deepEqual((await state()).scheduleLog,[]);
  // Re-run setup applies the site's schedule, moving the override into the log.
  assert.equal((await (await post({action:'runSetup',confirmRemovals:true})).json()).ok,true);
  const applied = await readStructure(TM_REF.key,scope);
  assert.equal(applied.pools.A.games[0].sourceGameId,'replacement-id');
  assert.equal(applied.pools.A.games.length,4);
  assert.equal((await readOverrides(TM_REF.key,scope))[p1],undefined);
  // Turning it back on removes the setting.
  await post({action:'setApplyScheduleChanges',enabled:true});
  assert.equal('applyScheduleChanges' in (await state()).config.events[TM_REF.key],false);
});

test('a bracket game missing from one page keeps its score, and the unconfirmed removal is logged', async t => {
  const scope = {teamKey:'test',seasonKey:'fall',eventKey:'bracket-gap'};
  const context = {...scope,scope,team:{norcalTeamId:'canonical'},catalog:{defaultTeamKey:'test'}};
  const parsed = normalizeTourneyMachineIds(parseTourneyMachineHtml(divisionHtml(),TM_REF),TM_REF.providerTeamId,'canonical');
  let structure = await buildTourneyMachineStructureFromParsed(TM_REF,parsed,{canonicalTeamId:'canonical',fetchTeamStatsFn:async()=>null});
  await writeStructure(TM_REF.key,structure,scope);
  let html = divisionHtml({scores:{B1:[5,3]}});
  t.mock.method(globalThis,'fetch',async () => new Response(html));
  const bracketScore = async () => (await readResults(TM_REF.key,scope)).bracketGames[structure.brackets[0].level].find(g => g.gameNo === 1);
  await runScoreCheck(TM_REF.key,structure,{context});
  assert.equal((await bracketScore()).topScore,5);
  html = divisionHtml({scores:{B1:[5,3]},omit:'B1'});
  await runScoreCheck(TM_REF.key,structure = await readStructure(TM_REF.key,scope),{context});
  assert.equal((await readStructure(TM_REF.key,scope)).meta.pendingScheduleChange.removed,1);
  assert.equal((await bracketScore()).topScore,5);
  html = divisionHtml({scores:{B1:[5,3]}});
  await runScoreCheck(TM_REF.key,await readStructure(TM_REF.key,scope),{context});
  assert.equal((await bracketScore()).topScore,5);
  const [entry] = await readScheduleLog(scope);
  assert.equal(entry.unconfirmed,true); assert.equal(entry.removed,1);
});

test('admin requires review before replacing a game, clears its old scores, and moves its overrides into the log', async t => {
  const admin = (await import('../netlify/functions/admin.js')).default;
  const {ensureScopedModel,readSeason,writeSeason,writeOverrides,readOverrides} = await import('../netlify/functions/lib/snapshot.js');
  await seedTestSite({ norcalTeamId:MY_ID, astRegion:'South Bay' });
  const season = await readSeason('team','season');
  season.featuredEventKey = 'replacement-test'; season.status = 'active';
  season.events['replacement-test'] = {key:'replacement-test',providerRef:TM_REF.key,providerTeamId:TM_REF.providerTeamId,config:{}};
  await writeSeason(season);
  const scope = {teamKey:'team',seasonKey:'season',eventKey:'replacement-test'};
  const parsed = normalizeTourneyMachineIds(parseTourneyMachineHtml(divisionHtml(),TM_REF),TM_REF.providerTeamId,MY_ID);
  const old = await buildTourneyMachineStructureFromParsed(TM_REF,parsed,{canonicalTeamId:MY_ID,fetchTeamStatsFn:async()=>null});
  await writeStructure(TM_REF.key,old,scope);
  const [first,second] = old.pools.A.games.map(g=>g.key);
  const results = await readResults(TM_REF.key,scope); results.games[first]={topScore:99}; results.games[second]={topScore:2};
  await writeResults(TM_REF.key,results,scope); await writeOverrides(TM_REF.key,{[first]:{topScore:99},[second]:{topScore:2}},scope);
  t.mock.method(globalThis,'fetch',async address => String(address).includes('tourneymachine.com')
    ? new Response(divisionHtml().replace('id-P1','replacement-id')) : new Response('',{status:404}));
  const post = confirmRemovals => admin(new Request('http://localhost/admin?key=test-admin-secret',{method:'POST',body:JSON.stringify({action:'runSetup',...scope,confirmRemovals})}));
  const state = async () => (await (await admin(new Request('http://localhost/admin?key=test-admin-secret',{method:'POST',body:JSON.stringify({action:'getState',...scope})}))).json());
  assert.deepEqual((await state()).scheduleLog,[]);
  const review = await (await post(false)).json();
  assert.equal(review.requiresConfirmation,true); assert.deepEqual(review.changes.replaced,[first]);
  assert.equal((await readResults(TM_REF.key,scope)).games[first].topScore,99);
  // A failed log write leaves the override in place for the next attempt.
  blobs.failWrites = k => k.endsWith(':replacement-test:scheduleLog');
  try { assert.notEqual((await post(true)).status,200); } finally { blobs.failWrites = null; }
  assert.equal((await readOverrides(TM_REF.key,scope))[first].topScore,99);
  const applied = await (await post(true)).json(); assert.equal(applied.ok,true);
  const [entry] = (await state()).scheduleLog;
  assert.equal(entry.source,'setup');
  assert.deepEqual(entry.movedOverrides.map(m => [m.key,m.override.topScore]),[[first,99]]);
  assert.equal((await readResults(TM_REF.key,scope)).games[first],undefined);
  const overrides = await readOverrides(TM_REF.key,scope);
  assert.equal(overrides[first],undefined); assert.equal(overrides[second].topScore,2);
});
