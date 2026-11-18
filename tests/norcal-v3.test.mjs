import test from 'node:test';
import assert from 'node:assert/strict';
import {buildStructure} from '../netlify/functions/lib/norcal.js';
import {combinedFixture} from './fixtures/norcal.mjs';
import { gameChangerOpponents } from '../netlify/functions/lib/gamechanger.js';
import { teamDisplayMap } from '../netlify/functions/lib/opponents.js';
test('v3 hydrates division rounds before reading pool and bracket schedules', async () => {
  const fixture = combinedFixture();
  const info = await fixture.fetchJson('info-v3.0');
  const rounds = info.divisions[0].rounds;
  info.divisions[0].hasSchedule = true; info.divisions[0].rounds = null;
  let loaded = false;
  const s = await buildStructure('v3',{myId:'ours',geocodeFn:async()=>null,fetchTeamStatsFn:async()=>null,
    fetchJson:async url => {
      if (url.includes('info-v3.0')) return structuredClone(info);
      if (url.includes('division-detail-v3.0')) { loaded = true; return {rounds}; }
      return fixture.fetchJson(url);
    }});
  assert.ok(loaded); assert.equal(s.poolOrder.length,2); assert.equal(s.brackets.length,2); assert.equal(s.meta.schedulePending,false);
});
test('v3 unpublished events use division date ranges and remain pending', async () => {
  const s = await buildStructure('pending',{myId:'ours',geocodeFn:async()=>null,fetchTeamStatsFn:async()=>null,
    fetchJson:async url => {
      if (url.includes('info-v3.0')) return {divisions:[{_key:'d',name:'10B/C',hasSchedule:false,rounds:null,starts:'2026-12-04T08:00:00Z',ends:'2026-12-06T08:00:00Z'}]};
      if (url.includes('header4EP')) return {name:'Test Cup'};
      if (url.includes('divisionFacilities')) return [];
      if (url.includes('divisionTeams')) return [];
      throw new Error('unexpected request');
    }});
  assert.deepEqual(s.meta.dates,['2026-12-04','2026-12-05','2026-12-06']); assert.equal(s.meta.schedulePending,true);
});

test('pending NorCal registrations use only selected divisions, deduplicate ids and retain opponent identity', async () => {
  const requested = [];
  const options = { myId:'own', divisionIds:['b','c'], geocodeFn:async()=>null, fetchTeamStatsFn:async()=>null,
    fetchJson:async url => {
      requested.push(url);
      if (url.includes('info-v3.0')) return {divisions:[{_key:'b',name:'10B'}, {_key:'c',name:'10C'}, {_key:'older',name:'12B'}]};
      if (url.includes('header4EP')) return {name:'Test event', teams0:[{_key:'unrelated',name:'12U Unrelated'}]};
      if (url.includes('divisionFacilities')) return [];
      if (url.endsWith('divisionTeams-v2.0/b')) return [{_key:'own',name:'10B - Our Team - Coach',location:'Test City, CA'},
        {_key:'opp',name:'10C - Sample Storm - Smith',location:'Example, CA-Northern'}];
      if (url.endsWith('divisionTeams-v2.0/c')) return [{_key:'opp',name:'10C - Sample Storm - Smith'}, {_key:null,name:'Invalid'}];
      throw new Error('unexpected URL '+url);
    } };
  const s = await buildStructure('test', options);
  s.meta.providerTeamId = 'own';
  assert.equal(s.meta.schedulePending, true);
  assert.equal(s.poolOrder.length, 0);
  assert.equal(s.meta.registeredTeams.length, 2);
  assert.deepEqual(s.meta.registeredTeams[1], {id:'opp',name:'Sample Storm - Smith',city:'Example',state:'CA',divisionIds:['b','c']});
  assert.ok(!requested.some(url => url.endsWith('divisionTeams-v2.0/older')));
  assert.deepEqual(gameChangerOpponents(s).map(t=>t.teamId), ['opp']);
  assert.equal(teamDisplayMap(s).opp.city, 'Example');
  assert.equal(teamDisplayMap(s).own.city, 'Test City');

  const hidden = await buildStructure('test', {...options, fetchJson:async url => {
    if (url.includes('info-v3.0')) return {divisions:[{_key:'b',name:'10B'},{_key:'c',name:'10C'}],whosPlayingHidden:true};
    assert.ok(!url.includes('divisionTeams'));
    return options.fetchJson(url);
  }});
  assert.deepEqual(hidden.meta.registeredTeams, []);
});
