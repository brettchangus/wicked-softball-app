import { seedTestSite } from './helpers/site-fixture.mjs';
const MY_ID = '101';
import test from 'node:test';
import assert from 'node:assert/strict';
import {installMemoryBlobStore} from './helpers/blob-store.mjs';
installMemoryBlobStore();
const storage=await import('../netlify/functions/lib/snapshot.js');
const {SETUP_VERSION}=await import('../netlify/functions/lib/tournament.js');
const handler=(await import('../netlify/functions/check-scores.js')).default;
test('failed pending discovery is persisted and retried only after one hour',async t=>{
  await seedTestSite({ norcalTeamId:MY_ID, astRegion:'South Bay' });
  const season=await storage.readSeason('team','season');
  const eventId='https://allstartournaments.com/fastpitch/example-cup/';
  season.status='active'; season.featuredEventKey='retry';
  season.events.retry={key:'retry',providerRef:eventId,config:{}};
  await storage.writeSeason(season);
  const scope={teamKey:season.teamKey,seasonKey:season.key,eventKey:'retry'};
  let now=Date.parse('2026-09-14T12:00:00Z'), calls=0;
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async()=>{calls++; throw new Error('team not published');});
  const original={meta:{eventId,setupVersion:SETUP_VERSION,norcalTeamId:MY_ID,schedulePending:true,generatedAt:'2026-09-13T00:00:00Z'}};
  await storage.writeStructure(eventId,original,scope);
  await handler(); assert.equal(calls,1);
  for(const minutes of [5,59]) {
    now=Date.parse('2026-09-14T12:00:00Z')+minutes*60000;
    assert.match(await (await handler()).text(),/deferred/); assert.equal(calls,1);
  }
  now=Date.parse('2026-09-14T13:00:00Z');
  await handler(); assert.equal(calls,2);
  assert.deepEqual(await storage.readStructure(eventId,scope),original);
  assert.equal(await storage.readSetupAttempt({...scope,eventKey:'other'}),null);
});

test('a successful rebuild clears the attempt so a later stale structure rebuilds immediately',async t=>{
  const season=await storage.readSeason('team','season');
  const eventId='https://allstartournaments.com/fastpitch/fall-classic/';
  season.status='active'; season.featuredEventKey='cleared';
  season.events.cleared={key:'cleared',providerRef:eventId,config:{}};
  await storage.writeSeason(season);
  const scope={teamKey:season.teamKey,seasonKey:season.key,eventKey:'cleared'};
  let now=Date.parse('2026-09-14T12:00:00Z'), calls=0;
  t.mock.method(Date,'now',()=>now);
  // Count AST page reads only — pending AST setup also looks up the team's season stats.
  t.mock.method(globalThis,'fetch',async url=>{ if(String(url).includes('allstartournaments.com')) calls++; return new Response('<title>Fall Classic 10-3-2026</title>');});
  await storage.writeStructure(eventId,{meta:{eventId,setupVersion:SETUP_VERSION-1,norcalTeamId:MY_ID,schedulePending:true,generatedAt:new Date(now).toISOString()}},scope);
  await handler(); assert.equal(calls,1);
  assert.equal((await storage.readStructure(eventId,scope)).meta.setupVersion,SETUP_VERSION);
  assert.equal(await storage.readSetupAttempt(scope),null);
  now+=5*60000;
  await storage.writeStructure(eventId,{meta:{eventId,setupVersion:SETUP_VERSION-1,norcalTeamId:MY_ID,schedulePending:true,generatedAt:new Date(now).toISOString()}},scope);
  assert.doesNotMatch(await (await handler()).text(),/deferred/); assert.equal(calls,2);
});

test('a failed rebuild of a published outdated structure is not deferred',async t=>{
  const season=await storage.readSeason('team','season');
  const eventId='https://allstartournaments.com/fastpitch/live-classic/';
  season.status='active'; season.featuredEventKey='live';
  season.events.live={key:'live',providerRef:eventId,config:{}};
  await storage.writeSeason(season);
  const scope={teamKey:season.teamKey,seasonKey:season.key,eventKey:'live'};
  let now=Date.parse('2026-09-14T12:00:00Z'), calls=0;
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async()=>{calls++; throw new Error('provider timeout');});
  await storage.writeStructure(eventId,{meta:{eventId,setupVersion:SETUP_VERSION-1,norcalTeamId:MY_ID,provider:'tourneymachine',dates:['2026-09-14']},poolOrder:[],pools:{},brackets:[]},scope);
  assert.match(await (await handler()).text(),/setup failed/); assert.equal(calls,1);
  now+=5*60000;
  assert.doesNotMatch(await (await handler()).text(),/deferred/); assert.equal(calls,2);
});

test('in the week before the tournament a pending schedule is looked for, and a failure retried, every 15 minutes',async t=>{
  const season=await storage.readSeason('team','season');
  const eventId='https://allstartournaments.com/fastpitch/soon-classic/';
  season.status='active'; season.featuredEventKey='soon';
  season.events.soon={key:'soon',providerRef:eventId,config:{}};
  await storage.writeSeason(season);
  const scope={teamKey:season.teamKey,seasonKey:season.key,eventKey:'soon'};
  const start=Date.parse('2026-09-15T19:00:00Z');
  let now=start, calls=0;
  t.mock.method(Date,'now',()=>now);
  t.mock.method(console,'error',()=>{});
  t.mock.method(globalThis,'fetch',async()=>{calls++; throw new Error('team not published');});
  // Tournament on Saturday 2026-09-19; today (Tuesday, Pacific) is within the week before.
  const pending={meta:{eventId,setupVersion:SETUP_VERSION,norcalTeamId:MY_ID,schedulePending:true,provider:'ast',
    dates:['2026-09-19','2026-09-20'],generatedAt:new Date(start-10*60000).toISOString()}};
  await storage.writeStructure(eventId,pending,scope);
  assert.doesNotMatch(await (await handler()).text(),/setup failed/); assert.equal(calls,0);
  now=start+5*60000;
  assert.match(await (await handler()).text(),/setup failed/); assert.equal(calls,1);
  now=start+15*60000;
  assert.match(await (await handler()).text(),/deferred/); assert.equal(calls,1);
  now=start+20*60000;
  assert.match(await (await handler()).text(),/setup failed/); assert.equal(calls,2);
});

test('a failed setup is written to the function log',async t=>{
  const season=await storage.readSeason('team','season');
  const eventId='https://allstartournaments.com/fastpitch/logged-classic/';
  season.status='active'; season.featuredEventKey='logged';
  season.events.logged={key:'logged',providerRef:eventId,config:{}};
  await storage.writeSeason(season);
  t.mock.method(Date,'now',()=>Date.parse('2026-09-14T12:00:00Z'));
  t.mock.method(globalThis,'fetch',async()=>{ throw new Error('AST discovery HTTP 503'); });
  const errors=[], logs=[];
  t.mock.method(console,'error',m=>errors.push(m));
  t.mock.method(console,'log',m=>logs.push(m));
  await handler();
  assert.ok(errors.some(m=>m.includes('team/season (logged) setup failed: AST discovery HTTP 503')), errors.join('\n'));
  assert.ok(logs.some(m=>/^check-scores: .*setup failed/.test(m)), logs.join('\n'));
});
