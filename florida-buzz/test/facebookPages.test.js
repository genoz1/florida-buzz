'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  formatTipsPageCaption,
  isDisneyWorldTipsEligible,
  looksLikeTipContent,
  resolveFacebookPageTargets,
  scrubTipsPageBody,
  tipsPageEnabled,
  tipsPageLinkLine,
} = require('../lib/facebookPages');

const tipsEnv = { FB_TIPS_PAGE_ID: '1', FB_TIPS_PAGE_ACCESS_TOKEN: 't' };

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

test('only Walt Disney World tip/guide content routes to Disney World Tips Daily', () => {
  assert.deepEqual(
    resolveFacebookPageTargets({ kind: 'guide', is_evergreen: true, title: 'Magic Kingdom rope drop guide' }, tipsEnv),
    ['tips']
  );
  assert.deepEqual(
    resolveFacebookPageTargets({ title: 'EPCOT Lightning Lane tips and tricks' }, tipsEnv),
    ['tips']
  );
  assert.deepEqual(
    resolveFacebookPageTargets({ kind: 'tips_boost', title: 'Disney World packing tip' }, tipsEnv),
    ['tips']
  );
  assert.deepEqual(
    resolveFacebookPageTargets({ kind: 'engagement', title: 'rope-drop-vs-late-entry' }, tipsEnv),
    ['tips']
  );
});

test('non-Disney stories stay on Florida Buzz even when tippy or evergreen', () => {
  assert.deepEqual(
    resolveFacebookPageTargets({ kind: 'guide', is_evergreen: true, title: 'Clearwater Beach packing guide' }, tipsEnv),
    ['main']
  );
  assert.deepEqual(
    resolveFacebookPageTargets({ title: 'Universal Epic Universe tips', kind: 'guide', is_evergreen: true }, tipsEnv),
    ['main']
  );
  assert.deepEqual(
    resolveFacebookPageTargets({ title: 'SeaWorld Orlando itinerary tip', is_evergreen: true }, tipsEnv),
    ['main']
  );
  assert.deepEqual(
    resolveFacebookPageTargets({ title: 'Disney Cruise packing tips', kind: 'guide' }, tipsEnv),
    ['main']
  );
  assert.deepEqual(
    resolveFacebookPageTargets({ title: 'Kennedy Space Center visitor guide', kind: 'guide' }, tipsEnv),
    ['main']
  );
  assert.deepEqual(
    resolveFacebookPageTargets({ title: 'Florida weekend city roundup tips', category: 'events' }, tipsEnv),
    ['main']
  );
  // Explicit tips target still cannot bypass the Disney World gate.
  assert.deepEqual(
    resolveFacebookPageTargets({ pageTarget: 'tips', title: 'Tampa food guide', kind: 'guide' }, tipsEnv),
    ['main']
  );
  assert.deepEqual(
    resolveFacebookPageTargets({ title: 'Disney Believe features announced', kind: 'news' }, tipsEnv),
    ['main']
  );
});

test('without tips credentials, tip content falls back to main Florida Buzz page', () => {
  assert.deepEqual(
    resolveFacebookPageTargets({ kind: 'guide', is_evergreen: true, title: 'Magic Kingdom guide' }, {}),
    ['main']
  );
});

test('isDisneyWorldTipsEligible requires a WDW signal and rejects competitors', () => {
  assert.equal(isDisneyWorldTipsEligible({ title: 'Magic Kingdom snack tip' }), true);
  assert.equal(isDisneyWorldTipsEligible({ title: 'Generic theme park guide', kind: 'guide' }), false);
  assert.equal(isDisneyWorldTipsEligible({ title: 'Universal Express tip', kind: 'guide' }), false);
  assert.equal(isDisneyWorldTipsEligible({ kind: 'engagement', topic: 'rope-drop-vs-late' }), true);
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
    /Click here for the full tip:\nhttps:\/\/thefloridabuzz\.com\/article\/magic-kingdom-rope-drop/
  );
  assert.doesNotMatch(caption, /Full tip on Florida Buzz/i);
  assert.equal(
    tipsPageLinkLine('https://thefloridabuzz.com/go/s/fbt/x'),
    'Click here for the full tip:\nhttps://thefloridabuzz.com/go/s/fbt/x'
  );
  assert.equal(looksLikeTipContent({ title: 'Lightning Lane strategy tip' }), true);
  assert.equal(looksLikeTipContent({ title: 'New fireworks soundtrack announced' }), false);
  // Evergreen alone is no longer treated as tippy shape.
  assert.equal(looksLikeTipContent({ is_evergreen: true, title: 'Quiet announcement' }), false);
});
