/* GameChanger link helpers, shared by index.html and the scouting report modal (assets/scouting-report.js,
   also loaded by admin.html). A classic script (no module): its top-level names are page globals, so it
   must load before either of those scripts uses them.

   A saved team link is the bare web profile (https://web.gc.com/teams/{id}), which a phone keeps on the
   website. The GameChanger app opens a team only from its /teams/{id}/team route, and only when the
   link opens in the named tab target="blank" (not target="_blank" rel="noopener"), so every app link
   pairs gameChangerAppUrl() with that target. */
// The app route for a GameChanger team profile URL, or '' when the URL isn't one.
function gameChangerAppUrl(url) {
  const gcTeamId = /^https:\/\/web\.gc\.com\/teams\/([^/?#]+)/i.exec(url || '')?.[1];
  return gcTeamId ? `https://web.gc.com/teams/${encodeURIComponent(gcTeamId)}/team` : '';
}
