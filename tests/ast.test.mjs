import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAstRef, buildAstStructure } from '../netlify/functions/lib/ast.js';

test('pending AST setup retains the park address for later coordinate reuse', async () => {
  const ref = parseAstRef('https://allstartournaments.com/fastpitch/example/', { astRegion:'South Bay', name:'Example' });
  const page = `<title>Example Cup 9-19-2026 | AST</title><h3>Sept 19th &#8211; 20th</h3>
    <p><b>Locations:<br /></b><strong><span style="text-decoration: underline;">South Bay<br /></span></strong>
    <a href="https://maps.google.com/maps?q=123%20Example%20St%20Example,%20CA%2000000"><b>EXC</b></a><b> = Example Park</b></p>`;
  const s = await buildAstStructure(ref, { readHtml:async () => page, canonicalTeamId:'canonical',
    fetchTeamStatsFn:async () => null, geocodeFn:async () => ({ lat:1, lon:2 }) });
  assert.deepEqual(s.meta.venue, { name:'', city:'South Bay', address:'123 Example St Example, CA 00000', lat:1, lon:2 });
});
