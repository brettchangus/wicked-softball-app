// GET/POST /api/highscores — the Homerun Derby leaderboard: one chart shared by every team and
// season (any team/season query parameters an older page sends are ignored). New entries use
// collision-safe individual records in `minigame-highscores`; compaction retains the best 500 and a
// fingerprinted cache avoids reading all of them on every request. The records left from when each
// team + season had its own board count toward the chart too (see `scoreRecords`).
import { getStore } from '@netlify/blobs';
import { createHash } from 'node:crypto';
import { strongReadsAvailable } from './lib/snapshot.js';
import {
  DERBY_CACHE_KEY, DERBY_SCORE_PREFIX, LEGACY_BOARD_KEY, OLD_BOARD_PREFIX, OLD_DEFAULT_BOARD_KEY,
  OLD_SCORE_PREFIX,
} from './lib/minigame.js';

const MAX_BOARD = 500;
const NAME_MAX = 20;
const BATTER_MAX = 40;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
});

const ranked = board => [...new Map(board.filter(Boolean).map(entry => [entry.id, entry])).values()]
  .sort((a, b) => b.homeRuns - a.homeRuns)
  .slice(0, MAX_BOARD);

const fingerprint = blobs => createHash('sha256').update(JSON.stringify(
  blobs.map(blob => [blob.key, blob.etag || '']).sort((a, b) => a[0].localeCompare(b[0])),
)).digest('hex');

// The store's records that hold scores: one per new score (`derby:score:{id}`), plus what was kept
// when each team + season had its own board — base arrays (`board:{team}:{season}`), one record
// per score (`score:{team}:{season}:{id}`), and the original global `board`, which counts only
// while the default season has no base array of its own (that season's old reset marker). The
// chart is always computed from what is in the store, so a reset (which deletes everything) can
// never be undone by a request that was reading at the same time.
const isScoreRecord = key => key.startsWith(DERBY_SCORE_PREFIX) || key.startsWith(OLD_SCORE_PREFIX);
function scoreRecords(blobs) {
  const keys = new Set(blobs.map(blob => blob.key));
  return blobs.filter(({ key }) => isScoreRecord(key) || key.startsWith(OLD_BOARD_PREFIX)
    || (key === LEGACY_BOARD_KEY && !keys.has(OLD_DEFAULT_BOARD_KEY)));
}

// A record that can't be read or parsed is left out rather than failing the whole chart.
const readEntries = (store, blobs) => Promise.all(blobs.map(blob => store.get(blob.key, { type:'json' }).catch(() => null)))
  .then(values => values.flatMap(value => Array.isArray(value) ? value : value ? [value] : []));

async function readBoard(store, submittedEntry = null) {
  const [listing, cached] = await Promise.all([
    store.list(),
    store.get(DERBY_CACHE_KEY, { type:'json' }).catch(() => null),
  ]);
  const blobs = scoreRecords(listing.blobs || []);
  if (!submittedEntry && cached?.fingerprint === fingerprint(blobs) && Array.isArray(cached.board)) {
    return cached.board;
  }

  let board;
  if (submittedEntry && Array.isArray(cached?.board)) {
    const submittedKey = `${DERBY_SCORE_PREFIX}${submittedEntry.id}`;
    if (cached.fingerprint === fingerprint(blobs.filter(blob => blob.key !== submittedKey))) {
      board = ranked([...cached.board, submittedEntry]);
    }
  }
  if (!board) board = ranked([...await readEntries(store, blobs), ...(submittedEntry ? [submittedEntry] : [])]);

  // Keep the per-score records bounded too. Their keys end in the score id, so pruning never
  // rewrites another submission and a concurrent unseen submission cannot be deleted. Old base
  // arrays are not pruned; they never grow.
  const keepIds = new Set(board.map(entry => String(entry.id)));
  const idOf = key => key.slice(key.lastIndexOf(':') + 1);
  const discarded = blobs.filter(({ key }) => isScoreRecord(key) && !keepIds.has(idOf(key)));
  await Promise.all(discarded.map(blob => store.delete(blob.key)));
  await store.setJSON(DERBY_CACHE_KEY, { fingerprint:fingerprint(blobs.filter(blob => !discarded.includes(blob))), board });
  return board;
}

export default async function handler(req) {
  if (req.method !== 'GET' && req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  // Strong reads make a just-submitted score visible on the next leaderboard request. The runtime
  // may lack the uncached edge URL (local tests/dev), so fall back gracefully.
  const store = strongReadsAvailable()
    ? getStore({ name:'minigame-highscores', consistency:'strong' })
    : getStore('minigame-highscores');

  if (req.method === 'GET') {
    try {
      return json({ board: await readBoard(store) });
    } catch (e) {
      return json({ error: e.message }, 500);
    }
  }

  try {
    const body = await req.json();
    const homeRuns = Number(body.homeRuns);
    if (!Number.isFinite(homeRuns)) return json({ error: 'homeRuns must be a number' }, 400);
    const hr = Math.max(0, Math.floor(homeRuns));
    const name = String(body.name ?? '').trim().slice(0, NAME_MAX) || 'Player';
    const batter = String(body.batter ?? '').trim().slice(0, BATTER_MAX);
    const id = Date.now() + '_' + Math.random().toString(36).slice(2);
    const date = new Date().toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles' });

    const entry = { id, name, batter, homeRuns: hr, date };
    await store.setJSON(`${DERBY_SCORE_PREFIX}${id}`, entry);
    const board = await readBoard(store, entry);
    const idx = board.findIndex(e => e.id === id);
    const rank = idx >= 0 ? idx + 1 : -1;
    return json({ id, rank, total: board.length, board });
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}

export const config = { path: '/api/highscores' };
