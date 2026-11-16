// Cron (every 5 min): keeps the live-results blob (L2) fresh + sends push notifications.
// - Auto-setup: (re)discovers + writes the structure blob when PUBLIC_EVENT_ID changes.
// - Window-gated: only does live work during the event date window (Pacific). The actual
//   score-pull (per-pool/bracket skipping, push on the completed transition) lives in
//   lib/scores.js so the admin "pull scores now" button can trigger it on demand too.
// - Pending schedules are rediscovered every 15 minutes in the week before play, hourly before
//   that (pendingScheduleCheckInterval), including weekdays. Published Tourney Machine and
//   NorCal schedules refresh hourly in the week before play and every five minutes during the event.
// - GameChanger season records (tokenless public profiles) refresh every 3 hours, and every
//   30 minutes from the tournament's first day through its last.
import { buildProviderStructure, structureIsCurrent, norcalScheduleRefreshDue, applyNorcalScheduleRefresh, isTournamentDay, pendingScheduleCheckInterval } from './lib/providers.js';
import { listSeasonContexts, readStructure, writeStructure, readOverrides, recordScheduleChanges, readSetupAttempt, writeSetupAttempt, clearSetupAttempt, readGameChangerRecords } from './lib/snapshot.js';
import { hasScheduleChanges, scheduleLogEntry, unconfirmedLogEntry, appliesScheduleChanges } from './lib/schedule-changes.js';
import { SETUP_VERSION } from './lib/tournament.js';
import { effectiveSelection } from './lib/context.js';
import { runScoreCheck } from './lib/scores.js';
import { linkedGameChangerRecordUrls, gameChangerRecordsRefreshDue, refreshGameChangerRecords } from './lib/gamechanger-records.js';

export default async function handler() {
  const contexts = await listSeasonContexts({ status:'active' });
  if (!contexts.length) return new Response('no active seasons', { status:200 });
  const todayPT = new Date(Date.now()).toLocaleDateString('en-CA', { timeZone:'America/Los_Angeles' });
  const outcomes = [], recordRefreshes = [];
  // Keep this sequential: provider discovery can fan out to many requests per event, and a
  // small youth-sports deployment benefits more from predictable provider load than parallelism.
  for (const context of contexts) {
    const { eventId, scope, team, event } = context;
    // A cancelled tournament is over: nothing is rebuilt, refreshed or re-read, so its stored
    // schedule and scores stay as they were.
    if (event?.cancelled) {
      outcomes.push(`${context.teamKey}/${context.seasonKey}: cancelled`);
      continue;
    }
    const selection = effectiveSelection(event);
    let structure = await readStructure(eventId, scope);
    // Records run off whatever structure is stored, before setup and the event window can skip
    // this context. They run alongside setup and the score check, never ahead of them, and are
    // collected before the tick returns.
    if (structure) recordRefreshes.push(refreshRecordsIfDue(context, structure, todayPT));
    // A frozen schedule (appliesScheduleChanges) changes only through Re-run setup: no rebuild, no
    // refresh. There is nothing to freeze before the schedule is published.
    const frozen = Boolean(structure && !structure.meta?.schedulePending && !appliesScheduleChanges(event));
    // An unpublished schedule is looked for every 15 minutes in the week before the tournament,
    // hourly otherwise (pendingScheduleCheckInterval); a failed look waits the same interval.
    const pendingInterval = pendingScheduleCheckInterval(structure?.meta, todayPT);
    if (!frozen && (!structureIsCurrent(structure, eventId, team, selection) || (structure?.meta?.schedulePending
      && Date.now() - Date.parse(structure.meta.generatedAt || 0) >= pendingInterval))) {
      // Only defer while there is nothing live to poll (no structure yet, or a pending schedule).
      // A published-but-outdated structure keeps retrying every tick so a transient failure
      // doesn't pause score checks for an hour mid-event.
      const attempt = !structure || structure.meta?.schedulePending ? await readSetupAttempt(scope) : null;
      if (attempt?.eventId === eventId && attempt?.setupVersion === SETUP_VERSION
        && Date.now() - Date.parse(attempt.attemptedAt) < pendingInterval) {
        outcomes.push(`${context.teamKey}/${context.seasonKey}: setup retry deferred`);
        continue;
      }
      try {
        await writeSetupAttempt(scope, { eventId, setupVersion:SETUP_VERSION, attemptedAt:new Date(Date.now()).toISOString() });
        structure = await buildProviderStructure(eventId, team, { providerTeamId: event?.providerTeamId, previousStructure:structure, selection });
        await writeStructure(eventId, structure, scope);
        // Only failures defer the next attempt; a success must not block a later rebuild.
        await clearSetupAttempt(scope);
      } catch (error) {
        logFailure(context, 'setup', error);
        outcomes.push(`${context.teamKey}/${context.seasonKey}: setup failed`);
        continue;
      }
    }
    if (structure.meta?.schedulePending) {
      outcomes.push(`${context.teamKey}/${context.seasonKey}: schedule pending`);
      continue;
    }
    // After an applied removal, the score check re-reads every pool and bracket once (as the admin
    // "pull scores" does): one already finished is otherwise never read again, so its stored
    // standings and bracket games would still include the removed games.
    let repollAll = false;
    if (!frozen && norcalScheduleRefreshDue(structure, todayPT, Date.now())) {
      const checkedAt = new Date(Date.now()).toISOString();
      try {
        // On tournament days this runs every check, so it reuses the stored team profiles.
        const next = await buildProviderStructure(eventId, team, { providerTeamId: event?.providerTeamId, previousStructure:structure, selection,
          reuseTeamProfiles:isTournamentDay(structure.meta, todayPT) });
        const previous = structure;
        const refresh = applyNorcalScheduleRefresh(previous, next, checkedAt);
        structure = refresh.structure;
        const { added, changed, removed } = refresh.changes;
        const source = 'refresh', provider = 'norcal';
        const entries = [refresh.unconfirmed && unconfirmedLogEntry({ at:checkedAt, source, provider, pending:refresh.unconfirmed })];
        if (refresh.applied && hasScheduleChanges(refresh.changes)) {
          const overrides = removed.length ? await readOverrides(eventId, scope) : {};
          entries.push(scheduleLogEntry({ at:checkedAt, source, provider, previous, next:structure, changes:refresh.changes, overrides }));
        }
        await recordScheduleChanges(scope, entries);
        repollAll = refresh.applied && removed.length > 0;
        outcomes.push(`${context.teamKey}/${context.seasonKey}: ${refresh.applied
          ? `schedule refreshed (${added.length} added, ${changed.length} changed, ${removed.length} removed)`
          : `schedule removal seen once (${removed.length} game(s)); applies if the next check shows it too`}`);
      } catch (error) {
        // Includes a read where a pool or bracket failed to load (applyNorcalScheduleRefresh).
        // Advance the check time anyway, so before the tournament an outage retries hourly rather
        // than every tick (a pending removal would otherwise make the refresh due on every check).
        // On tournament days the refresh is due on every check, failed or not: a schedule change
        // should show within minutes once NorCal recovers.
        logFailure(context, 'schedule refresh', error);
        const { pendingScheduleChange, ...meta } = structure.meta;
        structure = { ...structure, meta:{ ...meta, scheduleCheckedAt:checkedAt } };
        outcomes.push(`${context.teamKey}/${context.seasonKey}: schedule refresh failed`);
      }
      await writeStructure(eventId, structure, scope);
    }
    const dates = structure.meta?.dates || [];
    const inEvent = isTournamentDay(structure.meta, todayPT);
    const daysUntil = (Date.parse(dates[0]) - Date.parse(todayPT)) / 86400000;
    const preEventRefresh = structure.meta?.provider === 'tourneymachine' && daysUntil > 0 && daysUntil <= 7
      && Date.now() - Date.parse(structure.meta.scheduleCheckedAt || 0) >= 3600000;
    if (!inEvent && !preEventRefresh) {
      outcomes.push(`${context.teamKey}/${context.seasonKey}: off-window`);
      continue;
    }
    try {
      await runScoreCheck(eventId, structure, { context, force:repollAll });
      outcomes.push(`${context.teamKey}/${context.seasonKey}: checked`);
    } catch (error) {
      logFailure(context, 'score check', error);
      outcomes.push(`${context.teamKey}/${context.seasonKey}: score check failed`);
    }
  }
  outcomes.push(...(await Promise.all(recordRefreshes)).filter(Boolean));
  // Netlify doesn't log a scheduled function's response, so the summary goes to the function log.
  console.log(`check-scores: ${outcomes.join('; ')}`);
  return new Response(outcomes.join('\n'), { status:200 });
}

// GameChanger season records; resolves to an outcome line, or null when nothing was due.
// Never rejects, so a GameChanger failure can't affect the rest of the tick.
async function refreshRecordsIfDue(context, structure, todayPT) {
  const label = `${context.teamKey}/${context.seasonKey}`;
  try {
    const links = await linkedGameChangerRecordUrls(context, structure);
    const dates = [...(structure.meta?.dates || []), structure.meta?.bracketDate];
    if (!gameChangerRecordsRefreshDue(await readGameChangerRecords(context.scope), links, { dates, todayPT, now:Date.now() }))
      return null;
    const result = await refreshGameChangerRecords(context.scope, links, { now:Date.now() });
    return `${label}: GameChanger records refreshed (${result.checked} checked, ${result.changed} changed, ${result.failed} failed)`;
  } catch (error) {
    logFailure(context, 'GameChanger records refresh', error);
    return `${label}: GameChanger records refresh failed`;
  }
}

// Failures are caught so one context can't abort the tick; log them so they show in the function log.
function logFailure(context, step, error) {
  console.error(`check-scores: ${context.teamKey}/${context.seasonKey} (${context.eventKey}) ${step} failed: ${error?.message || error}`);
}

export const config = { schedule: '*/5 * * * *' };
