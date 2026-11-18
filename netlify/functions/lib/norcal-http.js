// Server-only NorCal transport shared by discovery, setup, team profiles and score polling.
// Local scripts can keep reading NorCal directly when no relay is configured.
export async function fetchNorcalJson(url, { timeoutMs = 12000, fetchImpl = fetch } = {}) {
  const upstream = new URL(url);
  if (upstream.origin !== 'https://norcalusasoftball.com' || !upstream.pathname.startsWith('/api/v1/')
    || upstream.search || upstream.hash) throw new Error('Invalid NorCal API URL');
  const relayUrl = String(process.env.NORCAL_RELAY_URL || '').trim();
  const secret = String(process.env.NORCAL_RELAY_SECRET || '').trim();
  const headers = { Accept:'application/json' };
  let target = upstream.href;
  if (relayUrl || secret) {
    if (!relayUrl || !secret) throw new Error('Configure both NORCAL_RELAY_URL and NORCAL_RELAY_SECRET');
    let relay;
    try { relay = new URL(relayUrl); } catch { throw new Error('Invalid NORCAL_RELAY_URL'); }
    if (relay.protocol !== 'https:' || relay.username || relay.password || relay.search || relay.hash
      || relay.pathname !== '/') throw new Error('NORCAL_RELAY_URL must be an HTTPS origin without a path or credentials');
    target = relay.origin + upstream.pathname;
    headers.Authorization = `Bearer ${secret}`;
  }
  let response;
  try {
    // Only the relay hop refuses redirects (the bearer token must never follow one); direct reads
    // follow them as they always did.
    response = await fetchImpl(target, { headers, redirect:relayUrl ? 'manual' : 'follow', signal:AbortSignal.timeout(timeoutMs) });
  } catch { throw new Error(`NorCal ${relayUrl ? 'relay' : 'API'} request failed or timed out (${upstream.pathname})`); }
  if (!response.ok) {
    // The relay answers 502 for every NorCal rejection and names NorCal's own status in the body,
    // so a 401/403 here is always the relay's (a wrong secret), never NorCal's.
    const upstreamStatus = relayUrl ? await response.json().then(body => body?.upstreamStatus, () => null) : null;
    throw new Error(`NorCal ${relayUrl ? 'relay' : 'API'} returned ${response.status}${upstreamStatus ? ` (NorCal ${upstreamStatus})` : ''} (${upstream.pathname})`);
  }
  try { return await response.json(); }
  catch { throw new Error(`NorCal ${relayUrl ? 'relay' : 'API'} returned invalid JSON (${upstream.pathname})`); }
}
