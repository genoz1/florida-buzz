'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  formatTipsPageCaption,
  looksLikeTipContent,
  resolveFacebookPageTargets,
  scrubTipsPageBody,
  tipsPageEnabled,
  tipsPageLinkLine,
} = require('../lib/facebookPages');

test('tips page stays off until credentials exist', () => {
  assert.equal(tipsPageEnabled({}), false);
  assert.equal(tipsPageEnabled({
    FB_TIPS_PAGE_ID: '123',
    FB_TIPS_PAGE_ACCESS_TOKEN: 'token',
  }), true);
  assert.equal(tipsPageEnabled({
    FB_TIPS_PAGE_ID: '123',
    FB_TIPS_PAGE_ACCESS_TOKEN: 'token',
    FB_TIPS_PAGE_ENABLED: 'false',
  }), false);
});

test('guides and tip stories route to tips page when configured', () => {
  const env = { FB_TIPS_PAGE_ID: '1', FB_TIPS_PAGE_ACCESS_TOKEN: 't' };
  assert.deepEqual(
    resolveFacebookPageTargets({ kind: 'guide', is_evergreen: true, title: 'Rope drop guide' }, env),
    ['tips']
  );
  assert.deepEqual(
    resolveFacebookPageTargets({ title: 'Magic Kingdom tips and tricks' }, env),
    ['tips']
  );
  assert.deepEqual(
    resolveFacebookPageTargets({ kind: 'tips_boost', title: 'Extra tip boost' }, env),
    ['tips']
  );
  assert.deepEqual(
    resolveFacebookPageTargets({ title: 'Disney Believe features announced', kind: 'news' }, env),
    ['main']
  );
});

test('without tips credentials, tip content falls back to main Florida Buzz page', () => {
  assert.deepEqual(
    resolveFacebookPageTargets({ kind: 'guide', is_evergreen: true, title: 'Guide' }, {}),
    ['main']
  );
});

test('tip captions scrub news-brand voice and keep a soft Florida Buzz tip URL', () => {
  const branded = scrubTipsPageBody(
    "Here's another Disney tip from The Florida Buzz. Arrive before rope drop."
  );
  assert.doesNotMatch(branded, /from The Florida Buzz/i);
  assert.match(branded, /Arrive before rope drop/i);

  const caption = formatTipsPageCaption({
    message: 'Arrive before rope drop for shorter waits.',
    link: 'https://thefloridabuzz.com/article/magic-kingdom-rope-drop',
  });
  assert.match(caption, /Would you use this on your next Disney trip\?/i);
  assert.match(
    caption,
    /Full tip:\nhttps:\/\/thefloridabuzz\.com\/article\/magic-kingdom-rope-drop/
  );
  assert.doesNotMatch(caption, /Full tip on Florida Buzz/i);
  assert.equal(
    tipsPageLinkLine('https://thefloridabuzz.com/article/x'),
    'Full tip:\nhttps://thefloridabuzz.com/article/x'
  );
  assert.equal(looksLikeTipContent({ title: 'Lightning Lane strategy tip' }), true);
  assert.equal(looksLikeTipContent({ title: 'New fireworks soundtrack announced' }), false);
});
