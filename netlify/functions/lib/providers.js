import { MY_ID, AGE_PREFIX, SETUP_VERSION, DEFAULT_TEAM_KEY, TOURNEY_MACHINE_TOURNAMENT_ID, TOURNEY_MACHINE_DIVISION_ID, TOURNEY_MACHINE_TEAM_ID } from './tournament.js';
import { buildStructure as buildNorcalStructure, detectNorcalEvent, geocode, fetchTeamStats } from './norcal.js';
import { buildAstStructure, parseAstRef, detectAstEvent } from './ast.js';
import { buildTourneyMachineStructure, preserveTourneyMachineTopology, detectTourneyMachineEvent } from './tourneymachine.js';
import { selectionHash } from './context.js';
import { structureChanges, confirmScheduleChange } from './schedule-changes.js';

export { structureChanges };

// `providerTeamIdHint` lets a caller that already knows an event's provider-side team id (e.g.
// the stored `event.providerTeamId` from season.events) supply it for a 2-part `tm:` ref that
// doesn't embed one — without this, re-discovery for any non-default Tourney Machine event would
// throw on every call (cron, re-run setup, pull scores) even though the id was already resolved
// once and recorded on the event.
export function parseEventRef(value, team = {}, providerTeamIdHint = null, selection = null) {
  const id = String(value || '').trim();
  // A saved AST discovery.manual correction (docs/tournament-setup-plan.md) overrides the team's
  // own astRegion/astTeamName defaults — per-tournament, since a team could reasonably be listed
  // under a slightly different exact roster name at different events.
  if (/^https:\/\/(?:www\.)?allstartournaments\.com\//i.test(id)) return parseAstRef(id, {
    ...team,
    astRegion: selection?.region || team.astRegion,
    astTeamName: selection?.teamName || team.astTeamName,
    // The detected (or corrected) team-list age wins over the team's Age fallback.
    agePrefix: selection?.age != null ? String(selection.age) : team.agePrefix,
  });
  const tm = id.match(/^tm:([^:]+):([^:]+)(?::([^:]+))?$/);
  if (tm) {
    const configured = (!team.key || team.key === DEFAULT_TEAM_KEY)
      && tm[1] === TOURNEY_MACHINE_TOURNAMENT_ID && tm[2] === TOURNEY_MACHINE_DIVISION_ID;
    const providerTeamId = tm[3] || providerTeamIdHint || (configured ? TOURNEY_MACHINE_TEAM_ID : null);
    if (!providerTeamId) throw new Error('a different Tourney Machine event requires tm:<tournament-id>:<division-id>:<provider-team-id>');
    return { key:id, provider:'tourneymachine', tournamentId:tm[1], divisionId:tm[2], providerTeamId };
  }
  if (/^\d+$/.test(id)) {
    const isDefaultTeam = !team.key || team.key === DEFAULT_TEAM_KEY;
    const providerTeamId = team.norcalTeamId || (isDefaultTeam ? MY_ID : null);
    if (!providerTeamId) throw new Error(`team "${team.key}" has no norcalTeamId configured`);
    return { key:id, provider:'norcal', eventId:id, providerTeamId };
  }
  throw new Error('event must be an AST event URL, NorCal numeric id or tm:<tournament-id>:<division-id>[:<provider-team-id>]');
}

// `selection` (docs/tournament-setup-plan.md Phase 1) is the merged detected+manual pick from
// an event's `discovery` block (see context.js effectiveSelection) — {divisionIds,
// sisterDivisionIds, providerTeamId, region, teamName}. NorCal honors divisionIds/
// sisterDivisionIds (which real divisions to fetch); Tourney Machine's divisionId/providerTeamId
// are resolved into the providerRef itself at save time (see admin.js's saveEvent) rather than
// applied here, so selection.providerTeamId is what actually reaches it, via parseEventRef's
// providerTeamIdHint fallback; AST honors region/teamName (overriding the team's own astRegion/
// astTeamName defaults). An event with no discovery block passes `undefined`, which behaves
// exactly as before (age-prefix division matching, team-level AST region/name defaults).
export async function buildProviderStructure(eventRef, team = {}, { providerTeamId: providerTeamIdHint = null, previousStructure = null, selection = null, reuseTeamProfiles = false } = {}) {
  const isDefaultTeam = !team.key || team.key === DEFAULT_TEAM_KEY;
  const canonicalTeamId = team.norcalTeamId || (isDefaultTeam ? MY_ID : null);
  if (!canonicalTeamId) throw new Error(`team "${team.key}" has no norcalTeamId configured`);
  const ref = parseEventRef(eventRef, team, providerTeamIdHint || selection?.providerTeamId, selection);
  const divisionIds = ref.provider === 'norcal' && selection?.divisionIds?.length
    ? [...new Set([...selection.divisionIds, ...(selection.sisterDivisionIds || [])])]
    : null;
  const profiles = teamProfileReader(previousStructure, canonicalTeamId, { reuse:reuseTeamProfiles });
  const structure = ref.provider === 'ast'
    ? await buildAstStructure(ref, { canonicalTeamId, geocodeFn:reuseVenueCoords(previousStructure) })
    : ref.provider === 'tourneymachine'
    ? await buildTourneyMachineStructure(ref, { canonicalTeamId })
    : await buildNorcalStructure(ref.eventId, {
        myId:canonicalTeamId, agePrefix:team.agePrefix || AGE_PREFIX, divisionIds,
        geocodeFn:reuseVenueCoords(previousStructure), fetchTeamStatsFn:profiles.read,
      });
  if (ref.provider === 'norcal') {
    if (profiles.failed.size) structure.meta.unreadProfiles = [...profiles.failed].sort();
    else delete structure.meta.unreadProfiles;
  }
  if (ref.provider !== 'ast') structure.meta.provider = ref.provider;
  structure.meta.providerTeamId = structure.meta.providerTeamId || ref.providerTeamId;
  if (ref.provider === 'tourneymachine') structure.meta.sourceProviderTeamId = ref.providerTeamId;
  structure.meta.norcalTeamId = canonicalTeamId;
  structure.meta.setupVersion = SETUP_VERSION;
  structure.meta.selectionHash = selectionHash(selection);
  return preserveTourneyMachineTopology(previousStructure, structure);
}

// Re-exported for admin.js/detect callers — kept alongside buildProviderStructure so the "detect"
// and "build" halves of docs/tournament-setup-plan.md's flow live behind one import. Each
// provider's detect() has its own shape (documented at its definition); admin.js's detectEvent
// action picks which one to call from the input's own shape (a NorCal id/URL, an AST URL, or a
// Tourney Machine tournament/division URL/ref).
export { detectNorcalEvent, detectTourneyMachineEvent, detectAstEvent };

// A rebuild of the same place reuses the stored coordinates instead of geocoding again, so neither
// the schedule refresh nor the pending-schedule check turns into a regular Nominatim lookup. A
// place is the same facility by name, else the same street address (AST's approximate park), else
// the same city with no facility named (NorCal before its schedule is published).
export function reuseVenueCoords(previousStructure, geocodeFn = geocode) {
  const venue = previousStructure?.meta?.venue;
  const same = facility => facility?.name ? venue.name === facility.name
    : facility?.address ? venue.address === facility.address
    : Boolean(facility?.city && !venue.name && venue.city === facility.city);
  return facility => venue && venue.lat != null && venue.lon != null && same(facility)
    ? { lat:venue.lat, lon:venue.lon }
    : geocodeFn(facility);
}

// Team profiles (season record, class, city: NorCal's Team/{id}, one request per team) for a
// NorCal build. A read that fails (an HTTP error such as a temporary 403, a timeout) keeps the
// profile the stored structure has, rather than saving the team as having none, and the team is
// listed in `meta.unreadProfiles` so the next build reads it again. A team NorCal doesn't know is
// not a failure: it is saved without a profile, as before.
// With `reuse` (the NorCal refresh on tournament days, which runs every check) profiles are not
// read again: nothing in them changes during play in a way the dashboard shows (live standings
// carry each team's record by then, and our own record and rank are refreshed after each of our
// games), so the stored ones are used, our own `meta.wicked` included. Only a team new to the
// schedule, or one whose last read failed, is read.
function teamProfileReader(previousStructure, myId, { reuse = false } = {}) {
  const stored = storedTeamProfiles(previousStructure, myId);
  const retry = new Set(previousStructure?.meta?.unreadProfiles || []);
  const failed = new Set();
  const read = async id => {
    const kept = stored(id);
    if (reuse && kept && !retry.has(id)) return kept;
    try { return await fetchTeamStats(id, { throwOnError:true }); }
    catch { failed.add(id); return kept; }
  };
  return { read, failed };
}

// The profile a stored structure has for a team, in fetchTeamStats' shape; null when it has none.
function storedTeamProfiles(previousStructure, myId) {
  const stored = new Map();
  for (const t of [...Object.values(previousStructure?.pools || {}).flatMap(p => p.teams || []),
    ...(previousStructure?.brackets || []).flatMap(b => b.teams || [])]) {
    if (t?.id && !stored.has(t.id)) stored.set(t.id, t);
  }
  const wicked = previousStructure?.meta?.wicked;
  return id => {
    const t = stored.get(id);
    const ours = id === myId && wicked;
    if (!t && !ours) return null;
    return { season:t?.sr, level:t?.level || null, registeredLevel:t?.registeredLevel || null, classLabel:t?.norcalClass || null,
      location:t?.city || t?.state ? { city:t.city || '', state:t.state || '' } : null,
      ...(ours ? { season:wicked.season ?? t?.sr, rank:wicked.rank ?? null, rankOf:wicked.rankOf ?? null,
        games:wicked.games || [], tournaments:wicked.tournaments || [] } : {}) };
  };
}

// Pacific dates the tournament is played on, bracket day included.
export const isTournamentDay = (meta, todayPT) => Boolean(meta?.dates?.includes(todayPT) || todayPT === meta?.bracketDate);

const HOUR_MS = 3600000;
export const PENDING_CHECK_SOON_MS = 15 * 60000;

// How often the cron looks for an unpublished schedule (a rebuild of a `schedulePending` structure),
// and how long a failed look waits before the next one: every 15 minutes from 7 days before the
// first day through the last day, so a schedule posted that week shows soon after it goes up;
// hourly otherwise, and when the dates aren't known yet.
export function pendingScheduleCheckInterval(meta, todayPT) {
  if (!meta?.dates?.length) return HOUR_MS;
  const lastDay = [meta.dates.at(-1), meta.bracketDate].filter(Boolean).sort().at(-1);
  const daysUntil = (Date.parse(meta.dates[0]) - Date.parse(todayPT)) / 86400000;
  return daysUntil <= 7 && todayPT <= lastDay ? PENDING_CHECK_SOON_MS : HOUR_MS;
}

// NorCal's schedule (times, fields, matchups, added games) is only read at setup, so the cron
// re-reads it on the same timing as Tourney Machine and AST: hourly in the week before the first
// day, then on every check (every 5 minutes) on the tournament's days. Tourney Machine refreshes
// inside runScoreCheck instead; pending schedules have their own rediscovery
// (pendingScheduleCheckInterval).
export function norcalScheduleRefreshDue(structure, todayPT, now = Date.now()) {
  const meta = structure?.meta || {};
  if (meta.provider !== 'norcal' || meta.schedulePending || !meta.dates?.length) return false;
  const lastDay = [meta.dates.at(-1), meta.bracketDate].filter(Boolean).sort().at(-1);
  const daysUntil = (Date.parse(meta.dates[0]) - Date.parse(todayPT)) / 86400000;
  if (daysUntil > 7 || todayPT > lastDay) return false;
  if (isTournamentDay(meta, todayPT)) return true;
  // A removal seen once is read again on the next check rather than an hour later.
  if (meta.pendingScheduleChange) return true;
  return now - Date.parse(meta.scheduleCheckedAt || meta.generatedAt || 0) >= HOUR_MS;
}

// Applies a refreshed NorCal structure, keeping the admin's tournament name. A read in which any
// pool or bracket failed to load (`meta.unreadParts`: buildStructure skips them) is a failed
// refresh, since those games would otherwise look removed, even on two reads in a row. A removal
// from a complete read waits for a second read that shows the same removal (lib/schedule-changes.js).
// While one waits, the stored schedule is kept and the refresh is due again on the next check.
export function applyNorcalScheduleRefresh(previous, next, checkedAt) {
  if (next.meta?.unreadParts?.length) throw new Error(`NorCal read incomplete: ${next.meta.unreadParts.join(', ')}`);
  const changes = { ...structureChanges(previous, next), replaced:[] };
  const { apply, pending, unconfirmed } = confirmScheduleChange(previous.meta?.pendingScheduleChange, changes, checkedAt);
  const meta = apply
    ? { ...next.meta, name:previous.meta?.name || next.meta?.name, scheduleCheckedAt:checkedAt }
    : { ...previous.meta, scheduleCheckedAt:checkedAt, pendingScheduleChange:pending };
  if (apply) delete meta.pendingScheduleChange;
  return { applied:apply, changes, unconfirmed, structure:{ ...(apply ? next : previous), meta } };
}

export function structureIsCurrent(structure, eventRef, team = {}, selection = null) {
  return structure?.meta?.eventId === String(eventRef)
    && structure?.meta?.setupVersion === SETUP_VERSION
    && structure?.meta?.norcalTeamId === (team.norcalTeamId || MY_ID)
    && (structure?.meta?.selectionHash ?? selectionHash(null)) === selectionHash(selection);
}
