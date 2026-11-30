'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tipCaption } = require('../scripts/facebook-tips-boost');

test('tipCaption uses community tips voice without news-brand framing', () => {
  const caption = tipCaption({
    title: 'Magic Kingdom rope drop',
    dek: 'Get to Main Street before ropes drop.',
    fb_caption: 'Arrive early for shorter waits on the big openers.',
  });
  assert.match(caption, /Would you try this on your next park day\?/i);
  assert.doesNotMatch(caption, /Florida Buzz/i);
  assert.doesNotMatch(caption, /Here's the latest/i);
});

test('tips boost script and schedule are wired for Tips Page only', () => {
  const root = path.join(__dirname, '..');
  const script = fs.readFileSync(path.join(root, 'scripts/facebook-tips-boost.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const schedule = fs.readFileSync(path.join(root, 'lib/scheduleConfig.js'), 'utf8');
  const pages = fs.readFileSync(path.join(root, 'lib/facebookPages.js'), 'utf8');

  assert.match(script, /kind:\s*'tips_boost'/);
  assert.match(script, /pageTarget:\s*'tips'/);
  assert.match(script, /tipsPageEnabled/);
  assert.match(script, /facebook_tips/);
  assert.match(schedule, /facebookTipsBoost/);
  assert.match(server, /facebook-tips-boost\.js/);
  assert.match(pages, /tips_boost/);
});
