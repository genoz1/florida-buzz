'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SEEDANCE, SEEDANCE_IMAGE } = require('../lib/reels/config');
const { buildQuickServiceVideos } = require('../lib/listVideos/quickService');
const { buildEverestSample } = require('../lib/listVideos/everestSample');
const { readPending, maybeStart } = require('../lib/listVideos/hostKickoff');

test('quick-service top 10 uses locked exterior and interior restaurant shots', () => {
  const shots = buildQuickServiceVideos();
  assert.equal(shots.length, 20);
  assert.equal(shots[0].view, 'exterior');
  assert.equal(shots[1].view, 'interior');
  for (const shot of shots) {
    assert.equal(shot.endpoint, SEEDANCE);
    assert.match(shot.input.prompt, /Do not fill the frame with a close-up of a dish/);
    assert.doesNotMatch(shot.input.prompt, /Show .+ at the counter/);
  }
});

test('Everest sample is two locked ride shots, not a food close-up', () => {
  const shots = buildEverestSample();
  assert.equal(shots.length, 2);
  assert.equal(shots[0].view, 'exterior');
  assert.equal(shots[1].view, 'attraction');
  assert.equal(shots[0].name, 'Expedition Everest');
  for (const shot of shots) {
    assert.equal(shot.endpoint, SEEDANCE);
    assert.notEqual(shot.endpoint, SEEDANCE_IMAGE);
    assert.equal(shot.input.aspect_ratio, '16:9');
    assert.equal(shot.input.generate_audio, false);
    assert.match(shot.input.prompt, /Locked tripod/);
    assert.match(shot.input.prompt, /Expedition Everest/);
    assert.doesNotMatch(shot.input.prompt, /dish at the counter/);
    assert.match(shot.spoken, /Expedition Everest/);
  }
});

test('host kickoff does not start paid video jobs', () => {
  assert.equal(readPending(), null);
  const result = maybeStart({ FAL_KEY: 'x' });
  assert.equal(result.started, false);
  assert.equal(result.reason, 'stopped');
});
