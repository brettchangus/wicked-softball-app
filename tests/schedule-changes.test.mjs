// Provider schedule changes (lib/schedule-changes.js): every change applies, removals and reused
// game numbers once a second read confirms them, and each one is recorded in the change log.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  confirmScheduleChange, withdrawnTeams, moveReplacedOverrides, scheduleLogEntry, unconfirmedLogEntry,
  appendScheduleLog, hasScheduleChanges, SCHEDULE_LOG_LIMIT, appliesScheduleChanges,
} from '../netlify/functions/lib/schedule-changes.js';

const structure = games => ({ meta:{ provider:'norcal' }, poolOrder:['A'], brackets:[],
  pools:{ A:{ games:games.map(([key, hid, aid]) => ({ key, gameNo:key.slice(1), hid, hn:hid.toUpperCase(), aid, an:aid.toUpperCase() })) } } });
const base = [['g1','a','b'], ['g2','c','x'], ['g3','a','x']];
const changes = (extra = {}) => ({ added:[], changed:[], removed:[], replaced:[], ...extra });

test('a removal or reused number applies only when the next read shows the same change', () => {
  assert.deepEqual(confirmScheduleChange(null, changes({ added:['g9'], changed:['g1'] }), 'T1'), { apply:true, pending:null, unconfirmed:null });

  const first = confirmScheduleChange(null, changes({ removed:['g3','g2'], added:['g9'] }), 'T1');
  assert.equal(first.apply, false);
  assert.deepEqual({ ...first.pending, signature:undefined }, { signature:undefined, firstSeenAt:'T1', removed:2, replaced:0, added:1 });
  // Same change, keys in another order: confirmed.
  assert.deepEqual(confirmScheduleChange(first.pending, changes({ removed:['g2','g3'] }), 'T2'), { apply:true, pending:null, unconfirmed:null });

  // A different removal starts over, and the first one is reported as never confirmed.
  const other = confirmScheduleChange(first.pending, changes({ removed:['g2'] }), 'T2');
  assert.equal(other.apply, false); assert.equal(other.pending.firstSeenAt, 'T2');
  assert.equal(other.unconfirmed.firstSeenAt, 'T1');
  // The page came back whole: everything else applies, and the removal is reported unconfirmed.
  const restored = confirmScheduleChange(first.pending, changes({ changed:['g1'] }), 'T2');
  assert.equal(restored.apply, true); assert.equal(restored.pending, null); assert.equal(restored.unconfirmed.firstSeenAt, 'T1');

  assert.equal(confirmScheduleChange(null, changes({ replaced:['g1'] }), 'T1').apply, false);
});

test('a tournament applies schedule changes unless an admin froze its schedule', () => {
  assert.equal(appliesScheduleChanges({ config:{} }), true);
  assert.equal(appliesScheduleChanges(undefined), true);
  assert.equal(appliesScheduleChanges({ config:{ applyScheduleChanges:false } }), false);
});

test('the log entry names the games as they were and the teams left with no games', () => {
  const previous = structure(base), next = structure([['g1','a','b']]);
  assert.deepEqual(withdrawnTeams(previous, next), ['C', 'X']);
  const entry = scheduleLogEntry({ at:'T', source:'refresh', previous, next,
    changes:changes({ removed:['g2','g3'], changed:['g1'] }), overrides:{ g3:{ topScore:4 } } });
  assert.deepEqual(entry, { at:'T', source:'refresh', provider:'norcal', added:0, changed:1,
    removed:['Game 2: C vs X', 'Game 3: A vs X'], replaced:[], withdrawn:['C', 'X'],
    orphanedOverrides:['Game 3: A vs X'], movedOverrides:[] });
  assert.equal(hasScheduleChanges(changes()), false);
  assert.equal(hasScheduleChanges(changes({ replaced:['g1'] })), true);
});

test('overrides on reused numbers move into the log; others stay', () => {
  const { overrides, moved } = moveReplacedOverrides({ g1:{ topScore:9, botScore:1 }, g2:{ status:'completed' } }, ['g1','g3'], structure(base));
  assert.deepEqual(overrides, { g2:{ status:'completed' } });
  assert.deepEqual(moved, [{ key:'g1', game:'Game 1: A vs B', override:{ topScore:9, botScore:1 } }]);
});

test('the log keeps the newest entries first, up to its limit', () => {
  const pending = { firstSeenAt:'T0', removed:1, replaced:0, added:0 };
  const log = appendScheduleLog([{ at:'old' }], unconfirmedLogEntry({ at:'T1', source:'refresh', provider:'norcal', pending }), null, { at:'T2' });
  assert.deepEqual(log.map(e => e.at), ['T2', 'T1', 'old']);
  assert.equal(log[1].unconfirmed, true);
  const full = appendScheduleLog(Array.from({ length:SCHEDULE_LOG_LIMIT }, (_, i) => ({ at:i })), { at:'new' });
  assert.equal(full.length, SCHEDULE_LOG_LIMIT); assert.equal(full[0].at, 'new');
});
