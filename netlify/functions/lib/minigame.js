// Homerun Derby mini-game data (docs: AGENTS.md "Home Run Derby"). The roster lives on each season
// record (`season.miniGame.roster`, `tournament` Blob store); the high-score chart is one board for
// every team and season, in the `minigame-highscores` store (keys below).
import { DEFAULT_TEAM_KEY, DEFAULT_SEASON_KEY } from './tournament.js';
import { seasonIsComplete } from './context.js';

export const MINI_GAME_TONES = ['light', 'tan', 'brown'];
export const MINI_GAME_HAIRS = ['brown', 'blond', 'black', 'red'];
export const ROSTER_MAX = 30;
export const PLAYER_NAME_MAX = 20;

// Cleans an admin-submitted roster. Blank names are dropped; a duplicate name (case-insensitive)
// is an error rather than a silent drop, since the game identifies players by name.
export function normalizeRoster(input) {
  if (!Array.isArray(input)) throw new Error('roster must be a list of players');
  const seen = new Set();
  const roster = [];
  for (const raw of input) {
    const name = String(raw?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, PLAYER_NAME_MAX);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) throw new Error(`"${name}" is on the roster more than once`);
    seen.add(key);
    const n = raw?.number === '' || raw?.number == null ? null : Number(raw.number);
    roster.push({
      name,
      number: Number.isInteger(n) && n >= 0 && n <= 99 ? n : null,
      tone: MINI_GAME_TONES.includes(raw?.tone) ? raw.tone : 'light',
      hair: MINI_GAME_HAIRS.includes(raw?.hair) ? raw.hair : 'brown',
      batsL: raw?.batsL === true,
      fieldsL: raw?.fieldsL === true,
    });
  }
  if (roster.length > ROSTER_MAX) throw new Error(`a roster can have at most ${ROSTER_MAX} players`);
  return roster;
}

// The roster the game should use. Both a missing roster and a saved empty list hide the game;
// player data is deliberately never supplied by a source-controlled fallback.
export function effectiveRoster({ teamKey, seasonKey, season } = {}) {
  if (Array.isArray(season?.miniGame?.roster)) return season.miniGame.roster;
  return [];
}

// Past teams the player can also bat as: every completed season in the catalog other than the one
// being viewed, with a saved roster, newest completion first. `readSeason(teamKey, seasonKey)` is
// injected so this stays testable without Blobs; a failed read just leaves that season out.
export function pastSeasonRefs(catalog, { teamKey, seasonKey } = {}) {
  return Object.entries(catalog?.teams || {}).flatMap(([tKey, team]) =>
    Object.entries(team?.seasons || {})
      .filter(([sKey, s]) => seasonIsComplete(s) && !(tKey === teamKey && sKey === seasonKey))
      .map(([sKey, s]) => ({ teamKey:tKey, seasonKey:sKey, teamName:team.name || tKey, seasonName:s.name || sKey })));
}

export async function pastMiniGameTeams(catalog, context = {}, readSeason) {
  const refs = pastSeasonRefs(catalog, context);
  const seasons = await Promise.all(refs.map(r => Promise.resolve().then(() => readSeason(r.teamKey, r.seasonKey)).catch(() => null)));
  return refs
    .map((r, i) => ({ ...r, roster:effectiveRoster({ season:seasons[i] }), completedAt:String(seasons[i]?.completedAt || '') }))
    .filter(t => t.roster.length)
    .sort((a, b) => b.completedAt.localeCompare(a.completedAt))
    .map(({ completedAt, ...t }) => t);
}

// `pastMiniGameTeams` for the snapshot, which every open tab polls about once a minute: the past
// teams are read once and kept for `ttlMs`, instead of reading every completed season on every
// poll. Completing, reopening, renaming or deleting a season changes the catalog's list of
// completed seasons, which reads them again right away; only a roster edited on an
// already-completed season waits for the TTL. Concurrent requests share one read.
export function cachedPastMiniGameTeams({ ttlMs = 10 * 60 * 1000, now = Date.now } = {}) {
  let entry = null;
  return async (catalog, { teamKey, seasonKey } = {}, readSeason) => {
    const key = JSON.stringify(pastSeasonRefs(catalog));
    if (!entry || entry.key !== key || now() - entry.at >= ttlMs) {
      entry = { key, at:now(), teams:pastMiniGameTeams(catalog, {}, readSeason) };
    }
    return (await entry.teams).filter(t => !(t.teamKey === teamKey && t.seasonKey === seasonKey));
  };
}

// The high-score chart: one record per score (so simultaneous players can't overwrite each other)
// and a cache of the merged top 500. highscores.js computes it from every score record in the store.
export const DERBY_CACHE_KEY = 'derby:cache';
export const DERBY_SCORE_PREFIX = 'derby:score:';

// Where scores lived when each team + season had its own board: `board:{team}:{season}` base
// arrays, `score:{team}:{season}:{id}` records, `cache:{team}:{season}` caches (no longer read),
// and the original global `board`, which only the default season read (and not once it had a base
// array of its own). They stay on the chart until a reset deletes them.
export const OLD_BOARD_PREFIX = 'board:';
export const OLD_SCORE_PREFIX = 'score:';
export const LEGACY_BOARD_KEY = 'board';
export const OLD_DEFAULT_BOARD_KEY = `${OLD_BOARD_PREFIX}${DEFAULT_TEAM_KEY}:${DEFAULT_SEASON_KEY}`;
