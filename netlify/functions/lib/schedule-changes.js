// Schedule changes found when a provider's schedule is read again: NorCal's hourly refresh,
// Tourney Machine's score check, and Re-run setup. Every change applies. Scores come from the
// provider on each check, so a game that comes back gets its score back, and an override on a
// removed game stays stored and attaches again if the game returns. Two things need care:
// - A read that loaded only partly looks like removed games: a Tourney Machine page cut short, or
//   a NorCal pool or bracket whose fetch failed (buildStructure skips it and lists it in
//   `meta.unreadParts`, which makes the NorCal refresh fail outright). So a removal or reused game
//   number applies only once the same change is seen on two reads in a row
//   (`confirmScheduleChange`); anything else in that read waits with it.
// - Tourney Machine keys games by number. When a number is reused for a different game, an admin
//   override on it would land on the new matchup, so it is moved into the change log instead
//   (`moveReplacedOverrides`) for the admin to re-enter. Callers save the log entry before the
//   overrides without it, since the entry is the override's only copy.
// Each applied change is recorded in the tournament's schedule change log (`scheduleLogEntry`).

export const SCHEDULE_LOG_LIMIT = 50;

const poolGames = s => Object.entries(s?.pools || {}).flatMap(([pool, p]) =>
  (p.games || []).map(g => ({ ...g, key:g.key || `pool:${pool}:${g.gameNo}`, pool })));
const bracketGames = s => (s?.brackets || []).flatMap(b =>
  (b.frame || []).map(g => ({ ...g, key:g.key || `bracket:${b.level}:${g.gameNo}` })));

// Diff two structures' schedules by stable game key: added/removed games, and games whose time,
// field, or matchup changed. Removed + added together can mean the provider renumbered games.
export function structureChanges(oldStructure, nextStructure) {
  const collect = s => [...poolGames(s), ...bracketGames(s)].map(g => [g.key, g]);
  const oldGames = new Map(collect(oldStructure));
  const nextGames = new Map(collect(nextStructure));
  const added = [...nextGames.keys()].filter(k => !oldGames.has(k));
  const removed = [...oldGames.keys()].filter(k => !nextGames.has(k));
  const changed = [...nextGames].filter(([k,g]) => oldGames.has(k) && ['time','fac','field','topId','botId','topName','botName','hid','aid','hn','an'].some(x => JSON.stringify(oldGames.get(k)[x]) !== JSON.stringify(g[x]))).map(([k]) => k);
  return { added, removed, changed, renumbered:Boolean(added.length && removed.length) };
}

export const hasScheduleChanges = changes => ['added', 'changed', 'removed', 'replaced']
  .some(kind => changes?.[kind]?.length);

// Whether the tournament site's schedule changes apply to this tournament (the default). An admin
// can freeze the schedule per tournament (admin Schedule changes card, `config.applyScheduleChanges`
// false), for when the site has problems or blocks us: no provider read then changes the stored
// schedule (no refresh, no automatic rebuild), only Re-run setup does. Scores are still read.
export const appliesScheduleChanges = event => event?.config?.applyScheduleChanges !== false;

// `pending` is the unconfirmed change stored from the previous read (`meta.pendingScheduleChange`).
// Returns whether this read applies, what to store as pending now, and a previous pending change
// that this read did not repeat (a partial read, or a change the provider undid), for the log.
export function confirmScheduleChange(pending, changes, at) {
  const removed = [...(changes.removed || [])].sort(), replaced = [...(changes.replaced || [])].sort();
  const signature = removed.length || replaced.length ? JSON.stringify([removed, replaced]) : null;
  if (signature && pending?.signature === signature) return { apply:true, pending:null, unconfirmed:null };
  const unconfirmed = pending ? { ...pending } : null;
  if (!signature) return { apply:true, pending:null, unconfirmed };
  return { apply:false, unconfirmed,
    pending:{ signature, firstSeenAt:at, removed:removed.length, replaced:replaced.length, added:(changes.added || []).length } };
}

const gameLabel = g => `Game ${g.gameNo ?? '?'}: ${g.hn || g.topName || 'TBD'} vs ${g.an || g.botName || 'TBD'}`;
const labeller = structure => {
  const games = new Map([...poolGames(structure), ...bracketGames(structure)].map(g => [g.key, g]));
  return key => games.has(key) ? gameLabel(games.get(key)) : key;
};

// Teams that had pool games before and have none now.
export function withdrawnTeams(previous, next) {
  const playing = new Set(poolGames(next).flatMap(g => [g.hid, g.aid]).filter(Boolean));
  const names = new Map();
  for (const g of poolGames(previous)) {
    if (g.hid) names.set(g.hid, g.hn || names.get(g.hid));
    if (g.aid) names.set(g.aid, g.an || names.get(g.aid));
  }
  return [...names].filter(([id]) => !playing.has(id)).map(([id, name]) => name || id);
}

// Splits off the overrides on reused game numbers; `moved` keeps each one with the game it was for.
export function moveReplacedOverrides(overrides = {}, replaced = [], previous = null) {
  const label = labeller(previous);
  const remaining = { ...overrides }, moved = [];
  for (const key of replaced) {
    if (!remaining[key]) continue;
    moved.push({ key, game:label(key), override:remaining[key] });
    delete remaining[key];
  }
  return { overrides:remaining, moved };
}

// One applied change, labelled with the games as they were before it.
export function scheduleLogEntry({ at, source, provider, previous, next, changes, overrides = {}, movedOverrides = [] }) {
  const label = labeller(previous);
  return {
    at, source, provider:provider || previous?.meta?.provider || null,
    added:changes.added.length, changed:changes.changed.length,
    removed:changes.removed.map(label), replaced:(changes.replaced || []).map(label),
    withdrawn:changes.removed.length ? withdrawnTeams(previous, next) : [],
    // Overrides on removed games stay stored (they attach again if the game returns).
    orphanedOverrides:changes.removed.filter(key => overrides[key]).map(label),
    movedOverrides,
  };
}

// A pending change the next read did not repeat; nothing was applied for it.
export const unconfirmedLogEntry = ({ at, source, provider, pending }) => ({
  at, source, provider, unconfirmed:true, firstSeenAt:pending.firstSeenAt,
  removed:pending.removed, replaced:pending.replaced, added:pending.added,
});

export const appendScheduleLog = (log, ...entries) =>
  [...entries.filter(Boolean).reverse(), ...(Array.isArray(log) ? log : [])].slice(0, SCHEDULE_LOG_LIMIT);
