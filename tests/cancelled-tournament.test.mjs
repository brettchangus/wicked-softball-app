import { seedTestSite } from './helpers/site-fixture.mjs';
const MY_ID = '101';
// Cancelled tournaments: flagged on the event record, treated as ended everywhere, scores kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { installMemoryBlobStore } from './helpers/blob-store.mjs';
installMemoryBlobStore();
process.env.ADMIN_SECRET = 'test-admin-secret';

const { withCancelledRows, withCancelledMeta } = await import('../netlify/functions/lib/context.js');
const storage = await import('../netlify/functions/lib/snapshot.js');
const { buildScheduleContext, buildSeasonScheduleContext } = await import('../netlify/functions/chat.js');
const adminHandler = (await import('../netlify/functions/admin.js')).default;
const snapshotHandler = (await import('../netlify/functions/snapshot.js')).default;
const cron = (await import('../netlify/functions/check-scores.js')).default;
const { SETUP_VERSION } = await import('../netlify/functions/lib/tournament.js');

const post = body => adminHandler(new Request('http://localhost/admin?key=test-admin-secret', {
  method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body),
}));

test('season rows are stamped from the event records, by key or provider reference', () => {
  const rows = [{ key:'a', name:'A' }, { name:'B', url:'https://norcal.registerplay.com/pages/event/222/1' }, { key:'c', name:'C' }];
  const events = { a:{ key:'a', providerRef:'111', cancelled:true }, b:{ key:'b', providerRef:'222', cancelled:true }, c:{ key:'c', providerRef:'333' } };
  assert.deepEqual(withCancelledRows(rows, events).map(row => !!row.cancelled), [true, true, false]);
  assert.equal(rows[0].cancelled, undefined, 'stored rows are not mutated');
  assert.equal(withCancelledRows(rows, { c:events.c }), rows, 'no copy when nothing is cancelled');
});

test('the public season list shows a cancelled tournament as cancelled whatever its dates', () => {
  const source = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const tail = source.slice(source.indexOf('function seasonRowStatus('));
  const classify = vm.runInNewContext(`(${tail.slice(0, tail.search(/^}/m) + 1)})`, { SEASON_OVER:true,
    seasonCalendarDates:row => row.startDate ? row : null, pacificTodayKey:() => '2026-09-14' });
  assert.equal(classify({ cancelled:true, startDate:'2026-09-20', endDate:'2026-09-21' }, false), 'cancelled');
  assert.equal(classify({ cancelled:true }, true), 'cancelled');
  assert.equal(classify({ startDate:'2026-09-20', endDate:'2026-09-21' }, false), 'done');
});

test('chat lists a cancelled tournament as cancelled and gives no projections for it', () => {
  const text = buildSeasonScheduleContext([
    { key:'a', name:'Fall Classic', startDate:'2026-10-03', endDate:'2026-10-04', cancelled:true },
    { key:'b', name:'Harvest Bash', startDate:'2026-10-17', endDate:'2026-10-18', cancelled:true },
  ], { currentKey:'b', today:'2026-09-14' });
  assert.match(text, /Fall Classic — cancelled/);
  assert.match(text, /Harvest Bash — CURRENT TOURNAMENT, CANCELLED/);
  assert.doesNotMatch(text, /upcoming/);

  const snap = { meta:{ name:'Harvest Bash', dates:['2026-10-17'], cancelled:true, schedulePending:true }, pools:{}, poolOrder:[], brackets:[] };
  const live = buildScheduleContext(snap);
  assert.match(live, /TOURNAMENT STATUS: CANCELLED/);
  assert.doesNotMatch(live, /NOT PUBLISHED YET/);
});

test('chat keeps a cancelled tournament\'s posted bracket tree but not our next-game outcomes', () => {
  const bracketSnap = { meta:{ name:'Bracket Bash', providerTeamId:'ours' }, pools:{}, poolOrder:[],
    brackets:[{ level:'championship', label:'Championship', teams:[], frame:[
      { gameNo:1, topId:'ours', topName:'Example Stars', botId:'x', botName:'Other Team', topSeed:null, botSeed:null, topGame:null, botGame:null },
    ] }], bracketGames:{ championship:[] } };
  const open = buildScheduleContext(bracketSnap);
  assert.match(open, /BRACKET STRUCTURE/);
  assert.match(open, /NEXT GAME — WIN\/LOSE OUTCOMES/);
  const cancelled = buildScheduleContext(withCancelledMeta(bracketSnap, { cancelled:true }));
  assert.match(cancelled, /BRACKET STRUCTURE/);
  assert.doesNotMatch(cancelled, /NEXT GAME — WIN\/LOSE OUTCOMES|PROJECTED RUN|SUNDAY OUTLOOK/);
  assert.equal(withCancelledMeta(bracketSnap, {}), bracketSnap);
});

test('setEventCancelled flags the tournament, the cron skips it, stored scores stay, and it can be restored', async t => {
  await seedTestSite({ norcalTeamId:MY_ID, astRegion:'South Bay' });
  const season = await storage.readSeason('team', 'season');
  const eventId = '4242424242';
  season.status = 'active'; season.featuredEventKey = 'rained-out';
  season.events['rained-out'] = { key:'rained-out', name:'Rained Out', providerRef:eventId, config:{} };
  season.seasonData.push({ key:'rained-out', name:'Rained Out', startDate:'2026-09-19', endDate:'2026-09-20', providerRef:eventId });
  await storage.writeSeason(season);
  const scope = { teamKey:'team', seasonKey:'season', eventKey:'rained-out' };
  // An outdated structure on a tournament day: the cron would otherwise rebuild and poll it.
  const structure = { meta:{ eventId, name:'Rained Out', setupVersion:SETUP_VERSION - 1, norcalTeamId:MY_ID, dates:['2026-09-19', '2026-09-20'] },
    pools:{}, poolOrder:[], brackets:[] };
  const results = { games:{ g1:{ topScore:5, botScore:2, status:'completed' } } };
  await storage.writeStructure(eventId, structure, scope);
  await storage.writeResults(eventId, results, scope);
  t.mock.method(Date, 'now', () => Date.parse('2026-09-19T18:00:00Z'));
  let fetches = 0;
  t.mock.method(globalThis, 'fetch', async () => { fetches++; throw new Error('provider must not be read'); });

  const res = await post({ action:'setEventCancelled', ...scope, cancelled:true });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.error, undefined);
  assert.equal(body.cancelled, true);
  assert.equal(body.season.events['rained-out'].cancelled, true);
  assert.equal(body.season.featuredEventKey, 'rained-out', 'it stays the active tournament');

  assert.match(await (await cron()).text(), /team\/season: cancelled/);
  assert.equal(fetches, 0);
  assert.deepEqual(await storage.readStructure(eventId, scope), structure);
  assert.deepEqual(await storage.readResults(eventId, scope), results);

  const snap = await (await snapshotHandler(new Request('http://localhost/api/snapshot?team=team&season=season'))).json();
  assert.equal(snap.meta.cancelled, true);
  assert.equal(snap.seasonData.find(row => row.key === 'rained-out').cancelled, true);
  assert.ok(snap.seasonData.filter(row => row.key !== 'rained-out').every(row => !row.cancelled));

  const restored = await (await post({ action:'setEventCancelled', ...scope, cancelled:false })).json();
  assert.equal(restored.cancelled, false);
  assert.equal((await storage.readSeason('team', 'season')).events['rained-out'].cancelled, undefined);
  assert.doesNotMatch(await (await cron()).text(), /: cancelled/);
});
