import { seedTestSite } from './helpers/site-fixture.mjs';
process.env.ADMIN_SECRET = 'test-admin-secret';
// Homerun Derby: roster helpers (pure), the one shared high-score chart, admin roster actions and
// the snapshot roster, against the in-memory Blob store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installMemoryBlobStore } from './helpers/blob-store.mjs';

const stores = installMemoryBlobStore();

const {
  normalizeRoster, effectiveRoster, pastMiniGameTeams, ROSTER_MAX,
  cachedPastMiniGameTeams, DERBY_CACHE_KEY, DERBY_SCORE_PREFIX, LEGACY_BOARD_KEY,
} = await import('../netlify/functions/lib/minigame.js');
const adminHandler = (await import('../netlify/functions/admin.js')).default;
const highscoresHandler = (await import('../netlify/functions/highscores.js')).default;
const snapshotHandler = (await import('../netlify/functions/snapshot.js')).default;
const { ensureScopedModel, readRev, readSeason, writeSeason } = await import('../netlify/functions/lib/snapshot.js');

const admin = body => adminHandler(new Request('http://localhost/admin?key=test-admin-secret', {
  method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body),
})).then(async r => ({ status:r.status, body:await r.json() }));
const scores = (query, body) => highscoresHandler(new Request(`http://localhost/api/highscores?${query}`, body
  ? { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body) }
  : { method:'GET' })).then(async r => ({ status:r.status, body:await r.json().catch(() => null) }));

let n = 0;
async function freshTeam() {
  const key = `derby-team-${++n}`;
  await admin({ action:'createTeam', team:{ key, name:'Derby Team', norcalTeamId:`id-${n}` } });
  await admin({ action:'createSeason', teamKey:key, season:{ key:'fall-2026', name:'Fall 2026' } });
  await admin({ action:'createSeason', teamKey:key, season:{ key:'spring-2027', name:'Spring 2027' } });
  return key;
}

test('normalizeRoster trims, defaults, drops blanks, and rejects duplicates and oversize rosters', () => {
  assert.deepEqual(normalizeRoster([
    { name:'  Player  One ', number:'7', tone:'tan', hair:'red', batsL:true, fieldsL:'yes' },
    { name:'', number:3 },
    { name:'Player B', number:120, tone:'purple', hair:'green' },
  ]), [
    { name:'Player One', number:7, tone:'tan', hair:'red', batsL:true, fieldsL:false },
    { name:'Player B', number:null, tone:'light', hair:'brown', batsL:false, fieldsL:false },
  ]);
  assert.throws(() => normalizeRoster([{ name:'Player A' }, { name:'player a' }]), /more than once/);
  assert.throws(() => normalizeRoster(Array.from({ length:ROSTER_MAX + 1 }, (_, i) => ({ name:`P${i}` }))), /at most/);
  assert.throws(() => normalizeRoster('nope'), /list of players/);
});

test('effectiveRoster uses only the saved season roster; missing or empty data hides the game', () => {
  assert.deepEqual(effectiveRoster({ teamKey:'x', seasonKey:'y', season:{ miniGame:{ roster:[{ name:'A' }] } } }), [{ name:'A' }]);
  assert.deepEqual(effectiveRoster({ teamKey:'team', seasonKey:'season', season:{ miniGame:{ roster:[] } } }), []);
  assert.deepEqual(effectiveRoster({ teamKey:'team', seasonKey:'season', season:{} }), []);
  assert.deepEqual(effectiveRoster({ teamKey:'other', seasonKey:'summer-2026', season:{} }), []);
});

// The chart's store, emptied so each test starts with no scores (and no old boards).
function emptyChart() {
  if (!stores.has('minigame-highscores')) stores.set('minigame-highscores', new Map());
  const hs = stores.get('minigame-highscores');
  hs.clear();
  return hs;
}

test('every team and season shares one high-score chart', async () => {
  await seedTestSite();
  emptyChart();
  const team = await freshTeam();
  const fall = `team=${team}&season=fall-2026`, spring = `team=${team}&season=spring-2027`;
  const concurrent = await Promise.all([
    scores(fall, { name:'Kid', batter:'Player A', homeRuns:9 }),
    scores(fall, { name:'Friend', batter:'Player A', homeRuns:7 }),
  ]);
  assert.ok(concurrent.every(result => result.status === 200));
  const spring8 = await scores(spring, { name:'Kid', batter:'Player B', homeRuns:8 });
  assert.equal(spring8.body.rank, 2);
  assert.equal(spring8.body.total, 3);
  // Any team/season an older page sends is ignored, and none is needed.
  for (const query of [fall, spring, 'team=nope&season=nope', ''])
    assert.deepEqual((await scores(query)).body.board.map(e => e.homeRuns), [9, 8, 7]);
  assert.equal((await scores('', { name:'x', homeRuns:'lots' })).status, 400);
});

test('the per-season boards from before stay on the chart; an unreadable record is skipped', async () => {
  const hs = emptyChart();
  hs.set(LEGACY_BOARD_KEY, JSON.stringify([{ id:'legacy', name:'Legacy', batter:'One', homeRuns:42 }]));
  hs.set('board:old-team:fall-2025', JSON.stringify([{ id:'base', name:'Base', batter:'Two', homeRuns:3 }]));
  hs.set('score:old-team:fall-2025:s1', JSON.stringify({ id:'s1', name:'Record', batter:'Three', homeRuns:7 }));
  hs.set('score:team:season:s2', JSON.stringify({ id:'s2', name:'Summer', batter:'Four', homeRuns:12 }));
  hs.set('score:old-team:fall-2025:bad', '{not json');
  hs.set('cache:old-team:fall-2025', JSON.stringify({ board:[{ id:'stale', name:'Stale', homeRuns:80 }] }));
  const first = await scores('');
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.board.map(e => e.name), ['Legacy', 'Summer', 'Record', 'Base']);

  hs.set('score:old-team:fall-2025:late', JSON.stringify({ id:'late', name:'Late', batter:'Five', homeRuns:99 }));
  const posted = await scores('', { name:'New', batter:'Six', homeRuns:20 });
  assert.equal(posted.body.rank, 3);
  assert.deepEqual((await scores('')).body.board.map(e => e.name), ['Late', 'Legacy', 'New', 'Summer', 'Record', 'Base']);
  assert.equal([...hs.keys()].filter(key => key.startsWith(DERBY_SCORE_PREFIX)).length, 1);
});

test('the original global board is left out once the default season had its own board', async () => {
  const hs = emptyChart();
  hs.set(LEGACY_BOARD_KEY, JSON.stringify([{ id:'legacy', name:'Legacy', homeRuns:42 }]));
  hs.set('board:team:season', JSON.stringify([]));   // that season's reset marker
  assert.deepEqual((await scores('')).body.board, []);
});

test('the chart compacts score records to 500 and cached reads do not fetch every entry', async () => {
  const hs = emptyChart();
  for (let i = 0; i < 505; i += 1) {
    const id = `seed-${i}`;
    hs.set(`${DERBY_SCORE_PREFIX}${id}`, JSON.stringify({ id, name:`Player ${i}`, batter:'Batter', homeRuns:i, date:'9/19/2026' }));
  }

  const first = await scores('');
  assert.equal(first.status, 200);
  assert.equal(first.body.board.length, 500);
  assert.equal(first.body.board.at(-1).homeRuns, 5);
  assert.equal([...hs.keys()].filter(key => key.startsWith(DERBY_SCORE_PREFIX)).length, 500);
  assert.equal(hs.has(DERBY_CACHE_KEY), true);

  stores.operations.length = 0;
  const second = await scores('');
  assert.equal(second.body.board.length, 500);
  assert.equal(stores.operations.filter(op => op.store === 'minigame-highscores'
    && op.operation === 'get' && op.key.startsWith(DERBY_SCORE_PREFIX)).length, 0);
});

test('a reset clears the whole chart, old boards included; deleting a season keeps its scores', async () => {
  await seedTestSite();
  const hs = emptyChart();
  hs.set(LEGACY_BOARD_KEY, JSON.stringify([{ id:'legacy', name:'Legacy', homeRuns:42 }]));
  hs.set('score:old-team:fall-2025:s1', JSON.stringify({ id:'s1', name:'Record', homeRuns:7 }));
  const team = await freshTeam();
  await scores(`team=${team}&season=fall-2026`, { name:'Kid', batter:'Player A', homeRuns:5 });

  await admin({ action:'deleteSeason', teamKey:team, seasonKey:'spring-2027' });
  await admin({ action:'deleteTeam', teamKey:team });
  assert.deepEqual((await scores('')).body.board.map(e => e.name), ['Legacy', 'Record', 'Kid']);

  const other = await freshTeam();
  const reset = await admin({ action:'resetHighScores', teamKey:other, seasonKey:'fall-2026' });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.rev, await readRev({ teamKey:other, seasonKey:'fall-2026' }));
  assert.deepEqual([...hs.keys()], []);
  assert.deepEqual((await scores('')).body.board, []);
});

test('a reset during a chart read is not undone by that read', async () => {
  const hs = emptyChart();
  hs.set(LEGACY_BOARD_KEY, JSON.stringify([{ id:'legacy', name:'Legacy', homeRuns:42 }]));
  hs.set('score:old-team:fall-2025:s1', JSON.stringify({ id:'s1', name:'Record', homeRuns:7 }));
  // The reset lands after the read has listed and fetched the records, before it writes the cache.
  stores.afterRead = (store, key) => { if (key === 'score:old-team:fall-2025:s1') hs.clear(); };
  try {
    assert.deepEqual((await scores('')).body.board.map(e => e.name), ['Legacy', 'Record']);
  } finally {
    stores.afterRead = null;
  }
  assert.deepEqual((await scores('')).body.board, []);
});

test('cachedPastMiniGameTeams reads past seasons once per TTL and again when the list changes', async () => {
  let clock = 0, reads = 0;
  const read = async (team, season) => { reads += 1; return { completedAt:season, miniGame:{ roster:[{ name:`${team} ${season}` }] } }; };
  const catalog = { teams:{ t:{ name:'T', seasons:{
    'summer-2025':{ name:'Summer 2025', status:'completed' }, 'summer-2026':{ name:'Summer 2026', status:'completed' },
    'fall-2026':{ name:'Fall 2026', status:'active' },
  } } } };
  const past = cachedPastMiniGameTeams({ ttlMs:1000, now:() => clock });
  const [a, b] = await Promise.all([
    past(catalog, { teamKey:'t', seasonKey:'fall-2026' }, read),
    past(catalog, { teamKey:'t', seasonKey:'summer-2026' }, read),
  ]);
  assert.deepEqual(a.map(t => t.seasonKey), ['summer-2026', 'summer-2025']);
  assert.deepEqual(b.map(t => t.seasonKey), ['summer-2025']);   // the viewed season is left out
  assert.equal(reads, 2);
  clock = 999;
  await past(catalog, {}, read);
  assert.equal(reads, 2);
  catalog.teams.t.seasons['fall-2026'].status = 'completed';   // completing a season reads again now
  assert.equal((await past(catalog, {}, read)).length, 3);
  assert.equal(reads, 5);
  clock = 2000;
  await past(catalog, {}, read);
  assert.equal(reads, 8);
});

test('completed seasons keep their own roster', async () => {
  await seedTestSite();
  const team = await freshTeam();
  await admin({ action:'setMiniGameRoster', teamKey:team, seasonKey:'fall-2026', roster:[{ name:'Fall Player A', number:7 }] });
  await admin({ action:'setMiniGameRoster', teamKey:team, seasonKey:'spring-2027', roster:[{ name:'Spring Player B', number:12 }] });
  const fallSeason = await readSeason(team, 'fall-2026');
  fallSeason.status = 'completed';
  await writeSeason(fallSeason);

  const fallSnapshot = await (await snapshotHandler(new Request(`http://localhost/api/snapshot?team=${team}&season=fall-2026`))).json();
  const springSnapshot = await (await snapshotHandler(new Request(`http://localhost/api/snapshot?team=${team}&season=spring-2027`))).json();
  assert.equal(fallSnapshot.comingSoon, true);
  assert.equal(fallSnapshot.context.season.status, 'completed');
  assert.deepEqual(fallSnapshot.miniGame.roster.map(p => p.name), ['Fall Player A']);
  assert.deepEqual(springSnapshot.miniGame.roster.map(p => p.name), ['Spring Player B']);
  await admin({ action:'deleteTeam', teamKey:team });   // keep its completed season out of later tests
});

test('admin saves a roster per season and copies from another season', async () => {
  await seedTestSite();
  const team = await freshTeam();
  const roster = [{ name:'Player A', number:7, tone:'tan', hair:'black', batsL:true, fieldsL:false }, { name:'Player B', number:'' }];
  const saved = await admin({ action:'setMiniGameRoster', teamKey:team, seasonKey:'fall-2026', roster });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.season.miniGame.roster, saved.body.roster);
  assert.ok(saved.body.season.updatedAt);
  assert.equal((await readSeason(team, 'fall-2026')).miniGame.roster.length, 2);

  const state = await admin({ action:'getState', teamKey:team, seasonKey:'fall-2026' });
  assert.deepEqual(state.body.miniGameRoster.map(p => p.name), ['Player A', 'Player B']);
  const copy = await admin({ action:'getMiniGameRoster', teamKey:team, seasonKey:'fall-2026', eventKey:null });
  assert.equal(copy.body.roster[0].number, 7);
  assert.deepEqual((await admin({ action:'getState', teamKey:team, seasonKey:'spring-2027' })).body.miniGameRoster, []);

  assert.equal((await admin({ action:'setMiniGameRoster', teamKey:team, seasonKey:'fall-2026', roster:[{ name:'A' }, { name:'a' }] })).status, 400);
});

test('the snapshot (including the coming-soon payload) carries this season\'s roster', async () => {
  await seedTestSite();
  const team = await freshTeam();
  await admin({ action:'setMiniGameRoster', teamKey:team, seasonKey:'fall-2026', roster:[{ name:'Player A', number:7 }] });
  const res = await snapshotHandler(new Request(`http://localhost/api/snapshot?team=${team}&season=fall-2026`));
  const snap = await res.json();
  assert.equal(snap.comingSoon, true);   // no tournament yet
  assert.deepEqual(snap.miniGame.roster.map(p => [p.name, p.number]), [['Player A', 7]]);
  const other = await (await snapshotHandler(new Request(`http://localhost/api/snapshot?team=${team}&season=spring-2027`))).json();
  assert.deepEqual(other.miniGame.roster, []);
});

test('pastMiniGameTeams lists other completed seasons with a roster, newest completion first', async () => {
  const catalog = { teams:{
    'old-team':{ name:'Old Team', seasons:{
      'summer-2025':{ name:'Summer 2025', status:'archived' },
      'summer-2026':{ name:'Summer 2026', status:'completed' },
      'fall-2026':{ name:'Fall 2026', status:'active' },
      'spring-2026':{ name:'Spring 2026', status:'completed' },
      'broken-2026':{ name:'Broken', status:'completed' },
    } },
    'new-team':{ name:'New Team', seasons:{ 'fall-2026':{ name:'Fall 2026', status:'completed' } } },
  } };
  const seasons = {
    'old-team/summer-2025':{ completedAt:'2025-08-01T00:00:00Z', miniGame:{ roster:[{ name:'Player A' }] } },
    'old-team/summer-2026':{ completedAt:'2026-08-01T00:00:00Z', miniGame:{ roster:[{ name:'Player B' }] } },
    'old-team/fall-2026':{ miniGame:{ roster:[{ name:'Active' }] } },
    'old-team/spring-2026':{ completedAt:'2026-05-01T00:00:00Z', miniGame:{ roster:[] } },
    'new-team/fall-2026':{ completedAt:'2026-11-01T00:00:00Z', miniGame:{ roster:[{ name:'Self' }] } },
  };
  const read = async (t, s) => {
    if (s === 'broken-2026') throw new Error('blob read failed');
    return seasons[`${t}/${s}`] || null;
  };
  const teams = await pastMiniGameTeams(catalog, { teamKey:'new-team', seasonKey:'fall-2026' }, read);
  // The viewed season, active seasons, empty rosters, and failed reads are all left out.
  assert.deepEqual(teams, [
    { teamKey:'old-team', seasonKey:'summer-2026', teamName:'Old Team', seasonName:'Summer 2026', roster:[{ name:'Player B' }] },
    { teamKey:'old-team', seasonKey:'summer-2025', teamName:'Old Team', seasonName:'Summer 2025', roster:[{ name:'Player A' }] },
  ]);
  assert.deepEqual(await pastMiniGameTeams(null, {}, read), []);
});

test('the snapshot serves past teams alongside this season\'s roster', async () => {
  await seedTestSite();
  const team = await freshTeam();
  const snap = await (await snapshotHandler(new Request(`http://localhost/api/snapshot?team=${team}&season=fall-2026`))).json();
  assert.ok(Array.isArray(snap.miniGame.pastTeams));
  assert.equal(snap.miniGame.pastTeams.some(t => t.teamKey === team && t.seasonKey === 'fall-2026'), false);
});

test('the page contains no source-controlled fallback roster', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /DEFAULT_MINI_GAME_ROSTER/);
});
