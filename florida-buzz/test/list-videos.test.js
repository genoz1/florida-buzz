'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SEEDANCE, SEEDANCE_IMAGE } = require('../lib/reels/config');
const { buildQuickServiceVideos } = require('../lib/listVideos/quickService');
const { readPending, maybeStart } = require('../lib/listVideos/hostKickoff');

test('quick-service top 10 uses locked exterior and interior restaurant shots', () => {
  const shots = buildQuickServiceVideos();
  assert.equal(shots.length, 20);
  assert.equal(shots[0].name, "Satu'li Canteen");
  assert.equal(shots[0].view, 'exterior');
  assert.equal(shots[1].view, 'interior');
  assert.equal(shots[19].name, 'Pecos Bill Tall Tale Inn and Cafe');
  assert.equal(shots[19].view, 'interior');
  for (const shot of shots) {
    assert.equal(shot.endpoint, SEEDANCE);
    assert.notEqual(shot.endpoint, SEEDANCE_IMAGE);
    assert.equal(shot.input.aspect_ratio, '16:9');
    assert.equal(shot.input.generate_audio, false);
    assert.match(shot.input.prompt, /Locked tripod/);
    assert.match(shot.input.prompt, /no pan, no zoom, no dolly/);
    assert.match(shot.input.prompt, /Do not fill the frame with a close-up of a dish/);
    assert.doesNotMatch(shot.input.prompt, /Show .+ at the counter/);
    assert.match(shot.input.prompt, new RegExp(shot.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    if (shot.view === 'exterior') assert.match(shot.input.prompt, /real exterior/);
    if (shot.view === 'interior') assert.match(shot.input.prompt, /real interior/);
    assert.match(shot.spoken, new RegExp(shot.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(shot.input.image_url, undefined);
  }
});

test('host kickoff stays off while generate is false', () => {
  assert.equal(readPending(), null);
  const result = maybeStart({ ...process.env, FAL_KEY: 'x' });
  assert.equal(result.started, false);
  assert.equal(result.reason, 'no pending run');
});
