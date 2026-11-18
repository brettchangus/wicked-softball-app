import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../scripts/norcal-relay/worker.mjs';
import { fetchNorcalJson } from '../netlify/functions/lib/norcal-http.js';
import { buildStructure, detectNorcalEvent } from '../netlify/functions/lib/norcal.js';
import { combinedFixture, noGeocode } from './fixtures/norcal.mjs';

const secret = 'test-only-secret-0123456789abcdef0123456789';
const env = { RELAY_SECRET:secret };
const path = '/api/v1/EP/info-v3.0/desktop/7022798372';
const request = (target = path, token = secret, method = 'GET') => new Request('https://relay.example' + target,
  { method, headers:token ? { Authorization:`Bearer ${token}` } : {} });
function configure(t, url, token) {
  const prior = { NORCAL_RELAY_URL:process.env.NORCAL_RELAY_URL, NORCAL_RELAY_SECRET:process.env.NORCAL_RELAY_SECRET };
  for (const [key, value] of Object.entries({ NORCAL_RELAY_URL:url, NORCAL_RELAY_SECRET:token })) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}

test('relay rejects missing/wrong authentication and missing secret before fetching', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('Unexpected upstream call'); });
  for (const token of [null, 'wrong', secret.replace('test', 'fake')])
    assert.equal((await worker.fetch(request(path, token), env)).status, 401);
  assert.equal((await worker.fetch(request(), {})).status, 503);
  assert.equal((await worker.fetch(request(), { RELAY_SECRET:'short' })).status, 503);
  assert.equal(calls, 0);
});

test('relay permits every required endpoint and never forwards credentials or cookies', async t => {
  const paths = [path, '/api/v1/EP/header4EP/1', '/api/v1/EP/division-detail-v3.0/2',
    '/api/v1/EP/divisionFacilities-v2.0/2', '/api/v1/EP/divisionTeams-v2.0/2', '/api/v1/EP/poolDisplay/false/3/2/0',
    '/api/v1/EP/Round/bracket/4/false', '/api/v1/Team/5'];
  const called = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    called.push(url);
    assert.equal(init.redirect, 'manual');
    assert.equal(new Headers(init.headers).has('Authorization'), false);
    assert.equal(new Headers(init.headers).has('Cookie'), false);
    return Response.json({ fixture:true });
  });
  for (const target of paths) {
    const response = await worker.fetch(request(target), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await response.json(), { fixture:true });
  }
  assert.deepEqual(called, paths.map(p => 'https://norcalusasoftball.com' + p));
});

test('relay rejects arbitrary targets, query strings, paths and write methods without fetching', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; });
  for (const target of ['/test', '/api/v1/Team/abc', '/api/v1/Team/1?url=https://example.com',
    '/https://example.com', '/api/v1/EP/poolDisplay/false/1/0/0', '/api/v1/admin'])
    assert.equal((await worker.fetch(request(target), env)).status, 404);
  assert.equal((await worker.fetch(request(path, secret, 'POST'), env)).status, 405);
  assert.equal(calls, 0);
});

test('relay rejects HTML, redirects, upstream errors and network failures', async t => {
  t.mock.method(console, 'error', () => {});
  for (const [response, expected] of [[new Response('challenge'), 502],
    [new Response('challenge', { status:403 }), 502], [new Response('unauthorized', { status:401 }), 502],
    [new Response(null, { status:302, headers:{ Location:'https://example.com' } }), 502], [null, 502]]) {
    const mock = t.mock.method(globalThis, 'fetch', async () => { if (!response) throw new Error('private details'); return response; });
    const result = await worker.fetch(request(), env);
    assert.equal(result.status, expected);
    assert.ok(!JSON.stringify(await result.json()).includes('private details'));
    mock.mock.restore();
  }
});

test('transport uses direct NorCal locally and authenticated relay when configured', async t => {
  configure(t, undefined, undefined);
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return Response.json({ ok:true }); };
  await fetchNorcalJson('https://norcalusasoftball.com' + path, { fetchImpl });
  process.env.NORCAL_RELAY_URL = 'https://relay.example'; process.env.NORCAL_RELAY_SECRET = secret;
  await fetchNorcalJson('https://norcalusasoftball.com' + path, { fetchImpl });
  assert.equal(calls[0].url, 'https://norcalusasoftball.com' + path);
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(calls[0].init.redirect, 'follow');
  assert.equal(calls[1].url, 'https://relay.example' + path);
  assert.equal(calls[1].init.headers.Authorization, `Bearer ${secret}`);
  assert.equal(calls[1].init.redirect, 'manual');
});

test('transport fails closed on invalid or partial configuration without leaking its secret', async t => {
  configure(t, undefined, undefined);
  let calls = 0;
  const fetchImpl = async () => { calls++; };
  for (const [url, token] of [['https://relay.example', ''], ['', secret], ['http://relay.example', secret],
    ['https://user:password@relay.example', secret], ['https://relay.example/path', secret],
    [`https://relay.example?token=${secret}`, secret]]) {
    process.env.NORCAL_RELAY_URL = url; process.env.NORCAL_RELAY_SECRET = token;
    await assert.rejects(fetchNorcalJson('https://norcalusasoftball.com' + path, { fetchImpl }), error => !error.message.includes(secret));
  }
  assert.equal(calls, 0);
});

test('transport reports relay errors without a direct fallback or leaking credentials', async t => {
  configure(t, 'https://relay.example', secret);
  for (const response of [new Response('unauthorized', { status:401 }), new Response('challenge'),
    new Response(null, { status:302, headers:{ Location:'https://elsewhere.example' } }), null]) {
    let calls = 0;
    await assert.rejects(fetchNorcalJson('https://norcalusasoftball.com' + path, { fetchImpl:async () => {
      calls++; if (!response) throw new Error(secret); return response;
    } }), error => !error.message.includes(secret));
    assert.equal(calls, 1);
  }
});

test('a NorCal rejection through the relay names NorCal\'s status, apart from a relay 401', async t => {
  configure(t, 'https://relay.example', secret);
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async () => new Response('challenge', { status:403 }));
  const rejected = await worker.fetch(request(), env);
  await assert.rejects(fetchNorcalJson('https://norcalusasoftball.com' + path, { fetchImpl:async () => rejected }),
    /relay returned 502 \(NorCal 403\)/);
  await assert.rejects(fetchNorcalJson('https://norcalusasoftball.com' + path,
    { fetchImpl:async () => Response.json({ error:'Unauthorized' }, { status:401 }) }), /relay returned 401 \(\/api/);
});

test('real discovery, setup, profile and bracket/pool reads all use the configured relay', async t => {
  configure(t, 'https://relay.example', secret);
  const fixture = combinedFixture();
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new URL(url).origin, 'https://relay.example');
    assert.equal(init.headers.Authorization, `Bearer ${secret}`);
    paths.push(new URL(url).pathname);
    return Response.json(String(url).includes('/Team/') ? { info:{ name:'Fixture Team', teamClass:'10-B' } }
      : await fixture.fetchJson(String(url)));
  });
  const detection = await detectNorcalEvent('1', { norcalTeamId:'ours', agePrefix:'10' });
  assert.equal(detection.detected.name, 'Combined Classic');
  const structure = await buildStructure('1', { myId:'ours', geocodeFn:noGeocode });
  assert.equal(structure.meta.name, 'Combined Classic');
  assert.equal(structure.meta.unreadParts, undefined);
  assert.ok(paths.some(p => p.includes('poolDisplay')));
  assert.ok(paths.some(p => p.includes('Round/bracket')));
  assert.ok(paths.some(p => p.includes('/Team/')));
});
