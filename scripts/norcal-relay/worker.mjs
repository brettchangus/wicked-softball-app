// Cloudflare module Worker. RELAY_SECRET is an encrypted Worker secret.
const ORIGIN = 'https://norcalusasoftball.com';
const ALLOWED_PATH = /^\/api\/v1\/(?:Team\/\d+|EP\/(?:info-v3\.0\/desktop\/\d+|header4EP\/\d+|division-detail-v3\.0\/\d+|divisionTeams-v2\.0\/\d+|divisionFacilities-v2\.0\/\d+|poolDisplay\/false\/\d+\/[1-9]\d*\/0|Round\/bracket\/\d+\/false))$/;

function json(body, status = 200) {
  return Response.json(body, { status, headers:{ 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' } });
}

async function authorized(request, secret) {
  const actual = request.headers.get('Authorization') || '';
  const expected = 'Bearer ' + secret;
  // Comparing fixed-length digests covers unequal lengths without an early return.
  const encode = value => new TextEncoder().encode(value);
  const [a, b] = await Promise.all([actual, expected].map(value => crypto.subtle.digest('SHA-256', encode(value))));
  const first = new Uint8Array(a), second = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < first.length; i++) difference |= first[i] ^ second[i];
  return difference === 0;
}

export default {
  /** @param {Request} request @param {{ RELAY_SECRET?: string }} env */
  async fetch(request, env = {}) {
    if (typeof env.RELAY_SECRET !== 'string' || env.RELAY_SECRET.length < 32)
      return json({ error:'Relay authentication is not configured.' }, 503);
    if (!await authorized(request, env.RELAY_SECRET)) return json({ error:'Unauthorized' }, 401);
    if (request.method !== 'GET') return new Response('Method not allowed', { status:405, headers:{ Allow:'GET', 'Cache-Control':'no-store' } });
    const url = new URL(request.url);
    if (url.search || !ALLOWED_PATH.test(url.pathname)) return json({ error:'Unknown NorCal endpoint.' }, 404);
    try {
      const upstream = await fetch(ORIGIN + url.pathname, {
        headers:{ Accept:'application/json', 'User-Agent':'TeamTournamentHub/1.0 NorCal relay' },
        // Shorter than every caller's own timeout (score polling waits 8s), so a slow NorCal read
        // ends here with an answer instead of after the caller has already given up.
        redirect:'manual', signal:AbortSignal.timeout(7000),
      });
      if (!upstream.ok) {
        console.error('NorCal relay upstream rejection:', url.pathname, upstream.status, upstream.headers.get('cf-ray'));
        // Always 502: passing NorCal's 401/403 through would look like a relay authentication failure.
        return json({ error:'NorCal rejected the upstream request.', upstreamStatus:upstream.status }, 502);
      }
      let data;
      try { data = await upstream.json(); }
      catch { return json({ error:'NorCal returned a non-JSON response.' }, 502); }
      return json(data);
    } catch (error) {
      console.error('NorCal relay request failed:', url.pathname, error instanceof Error ? error.message : String(error));
      return json({ error:'NorCal is unreachable or the request timed out.' }, 502);
    }
  },
};
