import { seedTestSite } from './helpers/site-fixture.mjs';
const MY_ID = '101';
// Hourly NorCal schedule refresh (check-scores): pure timing/apply rules, then the cron end to end
// against the in-memory Blob store with a mocked NorCal API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installMemoryBlobStore } from './helpers/blob-store.mjs';
import { router, pool, game, common } from './fixtures/norcal.mjs';
installMemoryBlobStore();

const { norcalScheduleRefreshDue, applyNorcalScheduleRefresh } = await import('../netlify/functions/lib/providers.js');
const storage = await import('../netlify/functions/lib/snapshot.js');
const { SETUP_VERSION } = await import('../netlify/functions/lib/tournament.js');
const handler = (await import('../netlify/functions/check-scores.js')).default;

const HOUR = 3600000;
const meta = extra => ({ provider:'norcal', dates:['2026-09-20','2026-09-21'], bracketDate:'2026-09-21',
  generatedAt:'2026-09-14T00:00:00Z', ...extra });

test('refresh is due hourly in the week before the first day and on every check during it, NorCal only', () => {
  const now = Date.parse('2026-09-14T12:00:00Z');
  assert.equal(norcalScheduleRefreshDue({ meta:meta() }, '2026-09-14', now), true);           // 6 days out
  assert.equal(norcalScheduleRefreshDue({ meta:meta() }, '2026-09-12', now), false);          // 8 days out
  assert.equal(norcalScheduleRefreshDue({ meta:meta() }, '2026-09-21', now), true);           // last day
  assert.equal(norcalScheduleRefreshDue({ meta:meta() }, '2026-09-22', now), false);          // after
  // Tournament days: every check, however recent the last read.
  const justChecked = meta({ scheduleCheckedAt:new Date(Date.parse('2026-09-20T17:00:00Z') - 60000).toISOString() });
  assert.equal(norcalScheduleRefreshDue({ meta:justChecked }, '2026-09-20', Date.parse('2026-09-20T17:00:00Z')), true);
  assert.equal(norcalScheduleRefreshDue({ meta:{ ...justChecked, dates:['2026-09-20'], bracketDate:'2026-09-21' } }, '2026-09-21',
    Date.parse('2026-09-21T17:00:00Z')), true);   // bracket day
  assert.equal(norcalScheduleRefreshDue({ meta:meta({ scheduleCheckedAt:new Date(now - HOUR + 1).toISOString() }) }, '2026-09-14', now), false);
  assert.equal(norcalScheduleRefreshDue({ meta:meta({ scheduleCheckedAt:new Date(now - HOUR).toISOString() }) }, '2026-09-14', now), true);
  assert.equal(norcalScheduleRefreshDue({ meta:meta({ provider:'tourneymachine' }) }, '2026-09-14', now), false);
  assert.equal(norcalScheduleRefreshDue({ meta:meta({ schedulePending:true }) }, '2026-09-14', now), false);
  // A removal waiting for its second read is read again on the next check.
  const recent = new Date(now - 60000).toISOString();
  assert.equal(norcalScheduleRefreshDue({ meta:meta({ scheduleCheckedAt:recent, pendingScheduleChange:{ removed:1 } }) }, '2026-09-14', now), true);
});

const structure = (games, name = 'NorCal Classic') => ({ meta:{ name, provider:'norcal' }, poolOrder:['A'], brackets:[],
  pools:{ A:{ games:games.map(([key, time]) => ({ key, gameNo:1, time, hid:'a', aid:'b' })) } } });

test('time changes and added games apply (keeping the admin name); a removal applies on the second read', () => {
  const previous = structure([['g1','2026-09-20T09:00:00'], ['g2','2026-09-20T11:00:00']], 'Custom Name');
  const moved = applyNorcalScheduleRefresh(previous,
    structure([['g1','2026-09-20T10:00:00'], ['g2','2026-09-20T11:00:00'], ['g3','2026-09-20T13:00:00']]), 'T');
  assert.equal(moved.applied, true);
  assert.deepEqual(moved.changes.changed, ['g1']); assert.deepEqual(moved.changes.added, ['g3']);
  assert.equal(moved.structure.meta.name, 'Custom Name');
  assert.equal(moved.structure.meta.scheduleCheckedAt, 'T');
  assert.equal(moved.structure.pools.A.games[0].time, '2026-09-20T10:00:00');

  // A failed pool fetch looks the same as removed games, so the first read only records it.
  const dropped = applyNorcalScheduleRefresh(previous, structure([['g1','2026-09-20T10:00:00']]), 'T');
  assert.equal(dropped.applied, false);
  assert.deepEqual(dropped.changes.removed, ['g2']);
  assert.deepEqual(dropped.structure.pools, previous.pools);
  assert.equal(dropped.structure.meta.scheduleCheckedAt, 'T');
  assert.equal(dropped.structure.meta.pendingScheduleChange.firstSeenAt, 'T');
  // ...and the refresh is due again on the next check instead of an hour later.
  assert.equal(norcalScheduleRefreshDue({ meta:meta({ ...dropped.structure.meta, provider:'norcal' }) }, '2026-09-14',
    Date.parse('2026-09-14T12:00:00Z')), true);

  const confirmed = applyNorcalScheduleRefresh(dropped.structure, structure([['g1','2026-09-20T10:00:00']]), 'T2');
  assert.equal(confirmed.applied, true);
  assert.deepEqual(confirmed.structure.pools.A.games.map(g => g.key), ['g1']);
  assert.equal(confirmed.structure.meta.pendingScheduleChange, undefined);
  assert.equal(confirmed.structure.meta.name, 'Custom Name');

  const restored = applyNorcalScheduleRefresh(dropped.structure, structure([['g1','2026-09-20T10:00:00'], ['g2','2026-09-20T11:00:00']]), 'T2');
  assert.equal(restored.applied, true);
  assert.equal(restored.unconfirmed.firstSeenAt, 'T');
  assert.equal(restored.structure.pools.A.games.length, 2);
});

test('a read in which a pool or bracket failed to load is a failed refresh, never a removal', () => {
  const previous = structure([['g1','2026-09-20T09:00:00'], ['g2','2026-09-20T11:00:00']]);
  const partial = structure([['g1','2026-09-20T09:00:00']]);
  partial.meta.unreadParts = ['pool pool-r/2'];
  assert.throws(() => applyNorcalScheduleRefresh(previous, partial, 'T'), /incomplete: pool pool-r\/2/);
});

test('the cron re-reads a published NorCal schedule hourly before play and applies a moved game time', async t => {
  await seedTestSite({ norcalTeamId:MY_ID, astRegion:'South Bay' });
  const season = await storage.readSeason('team', 'season');
  const eventId = '999';
  season.status = 'active'; season.featuredEventKey = 'norcal-refresh';
  season.events['norcal-refresh'] = { key:'norcal-refresh', providerRef:eventId, config:{} };
  await storage.writeSeason(season);
  const scope = { teamKey:season.teamKey, seasonKey:season.key, eventKey:'norcal-refresh' };

  let now = Date.parse('2026-07-29T19:00:00Z');   // Jul 29 PT: three days before the Aug 1–2 fixture event
  t.mock.method(Date, 'now', () => now);
  const division = { _key:'div10', name:'10U', rounds:[{ _key:'pool-r', type:'pool', name:'Pool Play', pools:[{}] }] };
  let gameTime = '2026-08-01T09:00:00';
  let fetches = 0, failPool = false;
  t.mock.method(globalThis, 'fetch', async url => {
    fetches++;
    const fixture = router({ 'info-v3.0':common([division]), 'header4EP':{ name:'Fixture Classic' },
      'poolDisplay/false/pool-r/1/0':failPool ? new Error('pool unavailable') : pool(1, [game('p1', 1, MY_ID, 'Example Stars', 'b2', 'B Team', gameTime)]) });
    return { ok:true, json:async () => fixture(String(url)) };
  });

  const { buildProviderStructure } = await import('../netlify/functions/lib/providers.js');
  const stored = await buildProviderStructure(eventId, { key:'team', norcalTeamId:MY_ID });
  stored.meta.name = 'Admin Name';
  stored.meta.venue = { ...stored.meta.venue, lat:1.2, lon:-2.3 };   // coords reused, no geocode fetch
  stored.meta.generatedAt = new Date(now - 2 * HOUR).toISOString();
  await storage.writeStructure(eventId, stored, scope);

  gameTime = '2026-08-01T10:30:00';
  fetches = 0;
  assert.match(await (await handler()).text(), /schedule refreshed \(0 added, 1 changed, 0 removed\)/);
  const refreshed = await storage.readStructure(eventId, scope);
  assert.equal(refreshed.pools[refreshed.poolOrder[0]].games[0].time, '2026-08-01T10:30:00');
  assert.equal(refreshed.meta.name, 'Admin Name');
  assert.deepEqual([refreshed.meta.venue.lat, refreshed.meta.venue.lon], [1.2, -2.3]);
  assert.ok(fetches > 0);
  const [entry] = await storage.readScheduleLog(scope);
  assert.deepEqual([entry.source, entry.provider, entry.changed, entry.removed], ['refresh', 'norcal', 1, []]);

  now += 30 * 60000;   // within the hour: no provider traffic
  fetches = 0;
  assert.doesNotMatch(await (await handler()).text(), /schedule/);
  assert.equal(fetches, 0);

  // Frozen by the admin: a due refresh and an outdated structure are both left alone.
  const frozen = await storage.readSeason('team', 'season');
  frozen.events['norcal-refresh'].config = { applyScheduleChanges:false };
  await storage.writeSeason(frozen);
  const outdated = await storage.readStructure(eventId, scope);
  outdated.meta.setupVersion = 'old';
  await storage.writeStructure(eventId, outdated, scope);
  gameTime = '2026-08-01T12:00:00';
  now += 2 * HOUR;
  fetches = 0;
  assert.doesNotMatch(await (await handler()).text(), /schedule|setup/);
  assert.equal(fetches, 0);
  const still = await storage.readStructure(eventId, scope);
  assert.deepEqual([still.meta.setupVersion, still.pools[still.poolOrder[0]].games[0].time], ['old', '2026-08-01T10:30:00']);
  frozen.events['norcal-refresh'].config = {};
  await storage.writeSeason(frozen);
  await storage.writeStructure(eventId, { ...still, meta:{ ...still.meta, setupVersion:SETUP_VERSION } }, scope);
  gameTime = '2026-08-01T10:30:00';

  // The pool's request fails: its game must not be read as removed.
  now += HOUR;
  failPool = true;
  assert.match(await (await handler()).text(), /schedule refresh failed/);
  const kept = await storage.readStructure(eventId, scope);
  assert.deepEqual(kept.pools[kept.poolOrder[0]].games.map(g => g.key), ['p1']);
  assert.equal(kept.meta.pendingScheduleChange, undefined);
});

test('an applied removal re-reads a finished pool, so its stored standings drop the removed game', async t => {
  await seedTestSite({ norcalTeamId:MY_ID, astRegion:'South Bay' });
  const season = await storage.readSeason('team', 'season');
  const eventId = '998';
  season.status = 'active'; season.featuredEventKey = 'norcal-latched';
  season.events['norcal-latched'] = { key:'norcal-latched', providerRef:eventId, config:{} };
  await storage.writeSeason(season);
  const scope = { teamKey:season.teamKey, seasonKey:season.key, eventKey:'norcal-latched' };
  let now = Date.parse('2026-08-01T19:00:00Z');   // the fixture event's first day
  t.mock.method(Date, 'now', () => now);
  const division = { _key:'div10', name:'10U', rounds:[{ _key:'pool-r', type:'pool', name:'Pool Play', pools:[{}] }] };
  const final = (key, no, top, topName, bot, botName, topScore, botScore) =>
    ({ ...game(key, no, top, topName, bot, botName), gameStatus:'completed', topScore, botScore });
  let games = [final('p1', 1, MY_ID, 'Example Stars', 'b2', 'B Team', 5, 1), final('p2', 2, 'b2', 'B Team', MY_ID, 'Example Stars', 3, 2)];
  let standings = [{ teamID:MY_ID, team:'Example Stars', record:'1-1' }, { teamID:'b2', team:'B Team', record:'1-1' }];
  t.mock.method(globalThis, 'fetch', async url => {
    const fixture = router({ 'info-v3.0':common([division]), 'header4EP':{ name:'Fixture Classic' },
      'poolDisplay/false/pool-r/1/0':pool(1, games, standings) });
    return { ok:true, json:async () => fixture(String(url)) };
  });
  const { buildProviderStructure } = await import('../netlify/functions/lib/providers.js');
  const stored = await buildProviderStructure(eventId, { key:'team', norcalTeamId:MY_ID });
  stored.meta.venue = { ...stored.meta.venue, lat:1.2, lon:-2.3 };
  await storage.writeStructure(eventId, stored, scope);
  const key = stored.poolOrder[0];
  const results = await storage.readResults(eventId, scope);
  results.games = { p1:{ topScore:5, botScore:1, status:'completed' }, p2:{ topScore:3, botScore:2, status:'completed' } };
  results.standings = { [key]:standings }; results.poolsDone = { [key]:true };
  await storage.writeResults(eventId, results, scope);
  const records = async () => (await storage.readResults(eventId, scope)).standings[key].map(r => r.record);

  // p2 is removed. The pool is finished, so a normal score check never reads it again.
  games = [games[0]];
  standings = [{ teamID:MY_ID, team:'Example Stars', record:'1-0' }, { teamID:'b2', team:'B Team', record:'0-1' }];
  assert.match(await (await handler()).text(), /schedule removal seen once/);
  assert.deepEqual(await records(), ['1-1', '1-1']);
  now += 5 * 60000;
  assert.match(await (await handler()).text(), /schedule refreshed \(0 added, 0 changed, 1 removed\)/);
  assert.deepEqual(await records(), ['1-0', '0-1']);
  assert.equal((await storage.readResults(eventId, scope)).poolsDone[key], true);
});

test('a failed profile read keeps the stored profile, and the team is read again on the next build', async t => {
  const { buildProviderStructure } = await import('../netlify/functions/lib/providers.js');
  const division = { _key:'div10', name:'10U', rounds:[{ _key:'pool-r', type:'pool', name:'Pool Play', pools:[{}] }] };
  let games = [game('p1', 1, MY_ID, 'Example Stars', 'b2', 'B Team')];
  const failing = new Set(), profileReads = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const team = /\/api\/v1\/Team\/([^/?]+)/.exec(String(url));
    if (team) {
      profileReads.push(team[1]);
      if (failing.has(team[1])) return { ok:false, status:403 };
      return { ok:true, json:async () => ({ info:{ city:`${team[1]} City`, state:'CA', teamClass:'10-B' },
        apex:{ win:3, loss:1, teamClass:'10B', stateRank:7, stateTeamCount:60 } }) };
    }
    const fixture = router({ 'info-v3.0':common([division]), 'header4EP':{ name:'Fixture Classic' },
      'poolDisplay/false/pool-r/1/0':pool(1, games) });
    return { ok:true, json:async () => fixture(String(url)) };
  });
  const teamKey = { key:'team', norcalTeamId:MY_ID };
  const teams = s => Object.fromEntries(Object.values(s.pools).flatMap(p => p.teams).map(x => [x.id, x]));
  const first = await buildProviderStructure('999', teamKey);
  first.meta.venue = { ...first.meta.venue, lat:1.2, lon:-2.3 };
  assert.equal(first.meta.unreadProfiles, undefined);

  // Week before: every profile is read. b2's and our reads fail; both keep what was stored.
  failing.add('b2'); failing.add(MY_ID);
  const rebuilt = await buildProviderStructure('999', teamKey, { previousStructure:first });
  assert.deepEqual([teams(rebuilt).b2.sr, teams(rebuilt).b2.level, teams(rebuilt).b2.city], ['3-1', '10B', 'b2 City']);
  assert.deepEqual(rebuilt.meta.wicked, first.meta.wicked);
  assert.deepEqual(rebuilt.meta.unreadProfiles, [MY_ID, 'b2'].sort());

  // Tournament day: a new team whose read fails is saved without a profile but read again next time.
  failing.clear(); failing.add('c3');
  games = [...games, game('p2', 2, 'c3', 'C Team', 'b2', 'B Team')];
  profileReads.length = 0;
  const day = await buildProviderStructure('999', teamKey, { previousStructure:first, reuseTeamProfiles:true });
  assert.deepEqual(profileReads, ['c3']);
  assert.equal(teams(day).c3.level, undefined);
  assert.deepEqual(day.meta.unreadProfiles, ['c3']);
  failing.clear();
  profileReads.length = 0;
  const next = await buildProviderStructure('999', teamKey, { previousStructure:day, reuseTeamProfiles:true });
  assert.deepEqual(profileReads, ['c3']);
  assert.deepEqual([teams(next).c3.level, teams(next).c3.city], ['10B', 'c3 City']);
  assert.equal(next.meta.unreadProfiles, undefined);
});

test('a tournament-day refresh reuses stored team profiles, ours included, fetching only new teams', async t => {
  const { buildProviderStructure } = await import('../netlify/functions/lib/providers.js');
  const division = { _key:'div10', name:'10U', rounds:[{ _key:'pool-r', type:'pool', name:'Pool Play', pools:[{}] }] };
  let games = [game('p1', 1, MY_ID, 'Example Stars', 'b2', 'B Team'), game('p2', 2, 'c3', 'C Team', 'd4', 'D Team')];
  const profileReads = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const team = /\/api\/v1\/Team\/([^/?]+)/.exec(String(url));
    if (team) {
      profileReads.push(team[1]);
      return { ok:true, json:async () => ({ info:{ city:`${team[1]} City`, state:'CA', teamClass:'10-B' },
        apex:{ win:3, loss:1, teamClass:team[1] === 'd4' ? null : '10B', stateRank:7, stateTeamCount:60 } }) };
    }
    const fixture = router({ 'info-v3.0':common([division]), 'header4EP':{ name:'Fixture Classic' },
      'poolDisplay/false/pool-r/1/0':pool(1, games) });
    return { ok:true, json:async () => fixture(String(url)) };
  });
  const teamKey = { key:'team', norcalTeamId:MY_ID };
  const first = await buildProviderStructure('999', teamKey);
  first.meta.venue = { ...first.meta.venue, lat:1.2, lon:-2.3 };
  assert.deepEqual(profileReads.sort(), [MY_ID, 'b2', 'c3', 'd4'].sort());

  // A new team (e5) is added: it is the only profile read. d4 (no class) and our team are reused.
  games = [...games, game('p3', 3, 'e5', 'E Team', 'd4', 'D Team')];
  profileReads.length = 0;
  const refreshed = await buildProviderStructure('999', teamKey, { previousStructure:first, reuseTeamProfiles:true });
  assert.deepEqual(profileReads, ['e5']);
  const teams = Object.fromEntries(Object.values(refreshed.pools).flatMap(p => p.teams).map(x => [x.id, x]));
  assert.deepEqual([teams.b2.sr, teams.b2.level, teams.b2.norcalClass, teams.b2.city, teams.b2.state, teams.b2.registeredLevel],
    ['3-1', '10B', 'B', 'b2 City', 'CA', 'B']);
  assert.deepEqual(refreshed.meta.wicked, first.meta.wicked);
  assert.equal(teams.d4.level, undefined);

  profileReads.length = 0;
  await buildProviderStructure('999', teamKey, { previousStructure:first });
  assert.equal(profileReads.length, 5);   // without the option, every team is read
});
