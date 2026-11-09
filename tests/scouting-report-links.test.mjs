import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { gameChangerAppUrl } from './helpers/gamechanger-links.mjs';

const source = fs.readFileSync(new URL('../assets/scouting-report.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function fn(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  const tail = source.slice(start);
  return tail.slice(0, tail.search(/^}/m) + 1);
}
const escLine = source.split('\n').find(line => line.startsWith('const scoutEsc='));
const ctx = vm.createContext({ gameChangerAppUrl });
vm.runInContext(`${escLine}\n${fn('scoutTeamLinkAttrs')}\n${fn('scoutLinks')}`, ctx);

test('a GameChanger class source opens the team in the app; a NorCal one opens a new tab', () => {
  assert.equal(ctx.scoutTeamLinkAttrs('https://web.gc.com/teams/opp42/schedule'), 'href="https://web.gc.com/teams/opp42/team" target="blank"');
  assert.equal(ctx.scoutTeamLinkAttrs('https://norcal.registerplay.com/pages/team/detail/123'),
    'href="https://norcal.registerplay.com/pages/team/detail/123" target="_blank" rel="noopener"');
  assert.match(fn('scoutGames'), /'<a '\+scoutTeamLinkAttrs\(level\.source\)\+'>class source<\/a>'/);
});

test('gameChangerAppUrl maps a team profile URL to the app route and rejects anything else', () => {
  assert.equal(gameChangerAppUrl('https://web.gc.com/teams/example-team-1/2026-fall-x?pid=Copy'), 'https://web.gc.com/teams/example-team-1/team');
  assert.equal(gameChangerAppUrl('https://example.com/teams/x'), '');
  assert.equal(gameChangerAppUrl(null), '');
});

test('scouting report GameChanger link opens the app team route in the named tab', () => {
  const html = ctx.scoutLinks({ sourceUrl:'https://web.gc.com/teams/example-team-1?pid=Copy', norcal:{ url:'https://norcal.example/team/1' } });
  assert.match(html, /href="https:\/\/web\.gc\.com\/teams\/example-team-1\/team" target="blank">GameChanger/);
  assert.match(html, /href="https:\/\/norcal\.example\/team\/1" target="_blank" rel="noopener">NorCal/);
});

test('a scouting source URL that is not a GameChanger team profile is linked unchanged', () => {
  assert.match(ctx.scoutLinks({ sourceUrl:'https://example.com/x' }), /href="https:\/\/example\.com\/x"/);
  assert.equal(ctx.scoutLinks({}), '');
});
