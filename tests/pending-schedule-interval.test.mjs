// How often an unpublished schedule is looked for, and coordinate reuse across those rebuilds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingScheduleCheckInterval, reuseVenueCoords, PENDING_CHECK_SOON_MS } from '../netlify/functions/lib/providers.js';

const HOUR = 3600000;
const meta = { dates:['2026-11-14','2026-11-15'] };

test('pending schedules are looked for every 15 minutes from a week out through the last day', () => {
  assert.equal(PENDING_CHECK_SOON_MS, 15 * 60000);
  assert.equal(pendingScheduleCheckInterval(meta, '2026-11-06'), HOUR);
  assert.equal(pendingScheduleCheckInterval(meta, '2026-11-07'), PENDING_CHECK_SOON_MS);
  assert.equal(pendingScheduleCheckInterval(meta, '2026-11-10'), PENDING_CHECK_SOON_MS);
  assert.equal(pendingScheduleCheckInterval(meta, '2026-11-15'), PENDING_CHECK_SOON_MS);
  assert.equal(pendingScheduleCheckInterval({ ...meta, bracketDate:'2026-11-16' }, '2026-11-16'), PENDING_CHECK_SOON_MS);
  assert.equal(pendingScheduleCheckInterval(meta, '2026-11-16'), HOUR);
});

test('without known dates the check stays hourly', () => {
  assert.equal(pendingScheduleCheckInterval(null, '2026-11-10'), HOUR);
  assert.equal(pendingScheduleCheckInterval({ dates:[] }, '2026-11-10'), HOUR);
});

test('stored coordinates are reused for the same facility, park address, or unnamed city', async () => {
  const calls = [];
  const geocode = async q => { calls.push(q); return { lat:1, lon:2 }; };
  const stored = venue => ({ meta:{ venue:{ lat:37.5, lon:-122, ...venue } } });
  assert.deepEqual(await reuseVenueCoords(stored({ name:'Central Park' }), geocode)({ name:'Central Park' }), { lat:37.5, lon:-122 });
  assert.deepEqual(await reuseVenueCoords(stored({ name:'', address:'200 Sample Ave' }), geocode)({ address:'200 Sample Ave' }), { lat:37.5, lon:-122 });
  assert.deepEqual(await reuseVenueCoords(stored({ name:'', city:'San Carlos' }), geocode)({ city:'San Carlos' }), { lat:37.5, lon:-122 });
  assert.equal(calls.length, 0);
  // A different place, a named facility replacing the city, or no stored coordinates geocodes again.
  await reuseVenueCoords(stored({ name:'', address:'100 Example Way' }), geocode)({ address:'200 Sample Ave' });
  await reuseVenueCoords(stored({ name:'', city:'San Carlos' }), geocode)({ name:'Central Park', city:'San Carlos' });
  await reuseVenueCoords({ meta:{ venue:{ name:'Central Park', lat:null, lon:null } } }, geocode)({ name:'Central Park' });
  await reuseVenueCoords(null, geocode)({ name:'Central Park' });
  assert.equal(calls.length, 4);
});
