# Optional NorCal relay

With both relay variables unset, functions read NorCal directly. The optional Cloudflare Worker in `worker.mjs` accepts authenticated GET requests for the specific NorCal API paths used by detection, setup, team profiles and score polling. It rejects query strings, unknown paths, redirects and non-JSON upstream responses, never forwards the incoming Authorization header to NorCal, and does not cache tournament data. Deploy the updated Worker before the Netlify changes that read registered teams: its endpoint allowlist must include `EP/divisionTeams-v2.0/{divisionId}`. It waits at most 7 seconds for NorCal, less than any caller's own timeout.

1. Choose a unique Worker name in `wrangler.jsonc` and review the region setting. Deploy from this directory with `npx wrangler deploy`; Netlify deploys do not deploy this Worker or its placement. The Worker rejects requests until configured.
2. Generate a random secret of at least 32 characters and save it as the Worker's encrypted secret binding `RELAY_SECRET`.
3. In the Netlify Functions environment set `NORCAL_RELAY_SECRET` to the same secret and `NORCAL_RELAY_URL` to your Worker's HTTPS origin, such as `https://relay.example.com`. Keep secrets out of files, browser code, logs and URLs.
4. Redeploy the functions and verify discovery from the admin page. Update the secret in both services when rotating it.

Requests require `Authorization: Bearer <secret>`. Every NorCal rejection is answered with 502 and NorCal's own status in `upstreamStatus`, so a 401 always means the relay secret was wrong. With either Netlify variable configured, both are required; relay failures are never retried directly.

## Placement

`wrangler.jsonc` pins the Worker to Region, Amazon Web Services (AWS), `us-west-1` (Northern California). NorCal has refused requests from some default Worker placements with HTTP 403. Always verify discovery from the deployed admin page after a Worker deployment; NorCal can still change its access rules, so placement is an observed fix, not an access guarantee.

Tests: `node --test tests/norcal-relay.test.mjs`.
