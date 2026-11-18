# Optional NorCal relay

With both relay variables unset, functions read NorCal directly. The optional Cloudflare Worker in `worker.mjs` accepts authenticated GET requests for the specific NorCal API paths used by detection, setup, team profiles and score polling. It rejects query strings, unknown paths, redirects and non-JSON upstream responses, never forwards the incoming Authorization header to NorCal, and does not cache tournament data. It waits at most 7 seconds for NorCal, less than any caller's own timeout.

1. Deploy `worker.mjs` as a Cloudflare Worker. It rejects requests until configured.
2. Generate a random secret of at least 32 characters and save it as the Worker's encrypted secret binding `RELAY_SECRET`.
3. In the Netlify Functions environment set `NORCAL_RELAY_SECRET` to the same secret and `NORCAL_RELAY_URL` to your Worker's HTTPS origin, such as `https://relay.example.com`. Keep secrets out of files, browser code, logs and URLs.
4. Redeploy the functions and verify discovery from the admin page. Update the secret in both services when rotating it.

Requests require `Authorization: Bearer <secret>`. Every NorCal rejection is answered with 502 and NorCal's own status in `upstreamStatus`, so a 401 always means the relay secret was wrong. With either Netlify variable configured, both are required; relay failures are never retried directly.

Tests: `node --test tests/norcal-relay.test.mjs`.
