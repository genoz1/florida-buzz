'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { brandSocialImageUrl, crossPostToOtherChannels } = require('../lib/crossPostSocial');

test('brandSocialImageUrl points at the shipped Like & Subscribe still', () => {
  assert.match(brandSocialImageUrl('https://thefloridabuzz.com'), /youtube-like-subscribe\.png$/);
});

test('crossPostToOtherChannels dry-run marks all requested platforms', async () => {
  const results = await crossPostToOtherChannels({
    slug: 'magic-kingdom-rope-drop-tips',
    title: 'Magic Kingdom rope drop tips',
    category: 'theme-parks',
    fbCaption: 'A useful Disney World tip for shorter waits.',
    imageUrl: 'https://thefloridabuzz.com/apple-touch-icon.png',
    dryRun: true,
    is_evergreen: true,
    kind: 'guide',
  });
  assert.equal(results.instagram, 'dry_run');
  assert.equal(results.threads, 'dry_run');
  assert.equal(results.pinterest, 'dry_run');
});

test('crossPost skips Pinterest for non-WDW content while still dry-running IG/Threads', async () => {
  const results = await crossPostToOtherChannels({
    slug: 'clearwater-beach-guide',
    title: 'Clearwater Beach weekend guide',
    category: 'beaches',
    fbCaption: 'A useful Florida tip.',
    imageUrl: 'https://thefloridabuzz.com/apple-touch-icon.png',
    dryRun: true,
  });
  assert.equal(results.instagram, 'dry_run');
  assert.equal(results.threads, 'dry_run');
  assert.equal(results.pinterest, 'topic_excluded');
});

test('guides, promo, engagement, city roundup, and boost wire cross-posting', () => {
  const root = path.join(__dirname, '..');
  const guide = fs.readFileSync(path.join(root, 'scripts/generate-guide.js'), 'utf8');
  const promo = fs.readFileSync(path.join(root, 'scripts/promo-post.js'), 'utf8');
  const engagement = fs.readFileSync(path.join(root, 'scripts/engagement-post.js'), 'utf8');
  const city = fs.readFileSync(path.join(root, 'scripts/city-roundup.js'), 'utf8');
  const boost = fs.readFileSync(path.join(root, 'scripts/social-channel-boost.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const schedule = fs.readFileSync(path.join(root, 'lib/scheduleConfig.js'), 'utf8');

  assert.match(guide, /crossPostToOtherChannels/);
  assert.match(promo, /crossPostToOtherChannels/);
  assert.match(engagement, /crossPostToOtherChannels/);
  assert.match(city, /crossPostToOtherChannels/);
  assert.match(boost, /publishArticlePin/);
  assert.match(boost, /wasRecentlyPinned/);
  assert.match(schedule, /socialChannelBoost/);
  assert.match(schedule, /facebookTipsBoost/);
  assert.match(server, /social-channel-boost\.js/);
  assert.match(server, /facebook-tips-boost\.js/);
  assert.match(server, /0 9,13,20/);
  assert.match(server, /0 8,12,17 \* \* \*/);
});
