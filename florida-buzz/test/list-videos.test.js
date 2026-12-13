'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SEEDANCE, SEEDANCE_IMAGE } = require('../lib/reels/config');
const { buildQuickServiceVideos } = require('../lib/listVideos/quickService');
const { readPending, maybeStart } = require('../lib/listVideos/hostKickoff');

test('quick-service top 10 is ten locked video clips of the real restaurants', () => {
  const shots = buildQuickServiceVideos();
  assert.equal(shots.length, 10);
  assert.deepEqual(shots.map((shot) => shot.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(shots[0].name, "Satu'li Canteen");
  assert.equal(shots[9].name, 'Pecos Bill Tall Tale Inn and Cafe');
  for (const shot of shots) {
    assert.equal(shot.endpoint, SEEDANCE);
    assert.notEqual(shot.endpoint, SEEDANCE_IMAGE);
    assert.equal(shot.input.aspect_ratio, '16:9');
    assert.equal(shot.input.generate_audio, false);
    assert.match(shot.input.prompt, /Locked tripod/);
    assert.match(shot.input.prompt, /no pan, no zoom, no dolly/);
    assert.match(shot.input.prompt, /No still photograph/);
    assert.match(shot.input.prompt, new RegExp(shot.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(shot.spoken, new RegExp(shot.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(shot.input.image_url, undefined);
  }
});

test('host kickoff stays off without FAL_KEY', () => {
  const pending = readPending();
  assert.equal(pending.id, 'qs-2026-12-13');
  assert.equal(pending.generate, true);
  assert.match(pending.statusPath, /^\/internal\/list-video-status-[a-f0-9]+$/);
  const result = maybeStart({ ...process.env, FAL_KEY: '' });
  assert.equal(result.started, false);
  assert.equal(result.reason, 'FAL_KEY missing');
});
