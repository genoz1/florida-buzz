'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  evaluatePinterestEligibility,
  isPinterestEligible,
} = require('../lib/pinterestEligibility');
const {
  PINTEREST_BOARDS,
  PINTEREST_PROFILE_URL,
  matchBoardsByName,
  resolvePinterestBoardId,
  routePinterestBoardKey,
} = require('../lib/pinterestBoards');
const {
  extractSlugFromPostDetail,
  pinterestArticleLink,
  publishArticlePin,
  wasRecentlyPinned,
} = require('../lib/pinterestPublish');
const { normalizePinCopy } = require('../lib/socialCopy');

test('eligibility allows WDW planning content and rejects weak theme-park-only signals', () => {
  assert.equal(isPinterestEligible({
    title: 'Magic Kingdom rope drop tips for shorter waits',
    category: 'theme-parks',
    is_evergreen: true,
    kind: 'guide',
  }), true);

  assert.equal(isPinterestEligible({
    title: 'New park hours announced',
    category: 'theme-parks',
    kind: 'news',
  }), false);

  assert.equal(isPinterestEligible({
    title: 'Theme park guide',
    category: 'theme-parks',
    kind: 'guide',
    is_evergreen: true,
  }), false);
});

test('eligibility exclusions cover Universal, SeaWorld, cruises, beaches, space, Disneyland, promos', () => {
  const cases = [
    { title: 'Epic Universe tip for first timers', category: 'theme-parks' },
    { title: 'SeaWorld Orlando packing list', category: 'theme-parks' },
    { title: 'Disney Cruise packing tips', category: 'cruises' },
    { title: 'Disneyland rope drop guide', category: 'theme-parks' },
    { title: 'Best Clearwater Beach tips', category: 'beaches' },
    { title: 'Kennedy Space Center launch guide', category: 'space' },
    { kind: 'newsletter', title: 'Daily Florida Buzz newsletter' },
    { kind: 'brand', title: 'Follow Florida Buzz' },
    { kind: 'city_roundup', title: 'Orlando weekend city roundup', category: 'events' },
  ];
  for (const content of cases) {
    const result = evaluatePinterestEligibility(content);
    assert.equal(result.ok, false, `expected exclude: ${content.title || content.kind}`);
  }
});

test('board routing picks specialty boards and falls back to planning', () => {
  assert.equal(routePinterestBoardKey({ title: 'Best EPCOT snacks' }), 'dining');
  assert.equal(routePinterestBoardKey({ title: 'Contemporary resort room tip' }), 'resorts');
  assert.equal(routePinterestBoardKey({ title: 'Lightning Lane strategy at Magic Kingdom' }), 'rides');
  assert.equal(routePinterestBoardKey({ title: 'Disney World on a budget' }), 'budget');
  assert.equal(routePinterestBoardKey({ title: 'Disney packing list for kids' }), 'packing');
  assert.equal(routePinterestBoardKey({ title: 'Disney Springs shopping tip' }), 'planning');

  const env = {
    PINTEREST_BOARD_ID: 'planning-1',
    PINTEREST_BOARD_DINING: 'dining-1',
    PINTEREST_BOARD_RIDES: 'rides-1',
  };
  assert.equal(resolvePinterestBoardId({ title: 'Best EPCOT snacks' }, env), 'dining-1');
  assert.equal(resolvePinterestBoardId({ title: 'Disney Springs tip' }, env), 'planning-1');
  // Missing specialty board → planning fallback
  assert.equal(resolvePinterestBoardId({ title: 'Budget Disney tips' }, env), 'planning-1');
});

test('matchBoardsByName maps catalog boards without creating duplicates', () => {
  const { matched, missingCatalog } = matchBoardsByName([
    { id: '111', name: 'Disney World Planning Tips' },
    { id: '222', name: 'Disney World Dining & Snacks' },
    { id: '999', name: 'Old Florida Misc' },
  ]);
  assert.equal(matched.length, 2);
  assert.equal(matched[0].key, 'planning');
  assert.equal(matched[1].key, 'dining');
  assert.ok(missingCatalog.some((b) => b.key === 'resorts'));
  assert.equal(PINTEREST_BOARDS.length, 6);
  assert.match(PINTEREST_PROFILE_URL, /disneyworldtipsdaily/);
});

test('pinterest article links keep Florida Buzz destination with tracking params', () => {
  const link = pinterestArticleLink('magic-kingdom-rope-drop', {
    SITE_URL: 'https://thefloridabuzz.com',
  });
  const url = new URL(link);
  assert.equal(url.origin + url.pathname, 'https://thefloridabuzz.com/article/magic-kingdom-rope-drop');
  assert.equal(url.searchParams.get('utm_source'), 'pinterest');
  assert.equal(url.searchParams.get('utm_medium'), 'organic_social');
  assert.equal(url.searchParams.get('utm_campaign'), 'disney_world_tips_daily');
  assert.equal(url.searchParams.get('utm_content'), 'magic-kingdom-rope-drop');
});

test('disney tips pin copy explains a useful planning benefit', () => {
  const pin = normalizePinCopy({
    pin_title: 'Rope drop these three rides first',
    pin_description: 'Start with the big openers before crowds build.',
    disneyTipsMode: true,
  });
  assert.match(pin.pin_title, /Disney World Tip/i);
  assert.match(pin.pin_description, /Florida Buzz|TheFloridaBuzz\.com/i);
});

test('duplicate prevention reads pinterest post_log independently', async () => {
  assert.equal(extractSlugFromPostDetail('Tip [link:https://thefloridabuzz.com/article/mk-tips?utm_source=pinterest]'), 'mk-tips');

  const client = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        gte() { return this; },
        limit() {
          return Promise.resolve({
            data: [{ detail: 'MK tip [link:https://thefloridabuzz.com/article/mk-tips]' }],
            error: null,
          });
        },
      };
    },
  };
  assert.equal(await wasRecentlyPinned('mk-tips', { client }), true);
  assert.equal(await wasRecentlyPinned('other-slug', { client }), false);
});

test('publishArticlePin skips ineligible content before calling createPin', async () => {
  let called = false;
  const result = await publishArticlePin({
    title: 'Clearwater Beach weekend guide',
    category: 'beaches',
    slug: 'clearwater-weekend',
    imageUrl: 'https://thefloridabuzz.com/apple-touch-icon.png',
  }, {
    dryRun: true,
    createPinFn: async () => { called = true; },
    env: {
      PINTEREST_ACCESS_TOKEN: 'token',
      PINTEREST_BOARD_ID: 'board',
      SITE_URL: 'https://thefloridabuzz.com',
    },
  });
  assert.equal(result.status, 'skipped');
  assert.equal(result.reason, 'topic_excluded');
  assert.equal(called, false);
});

test('publishArticlePin dry-run routes eligible WDW guides to the dining board', async () => {
  const result = await publishArticlePin({
    title: 'Best EPCOT snacks for park day',
    dek: 'Disney World snack strategy',
    category: 'theme-parks',
    slug: 'epcot-snacks',
    imageUrl: 'https://thefloridabuzz.com/apple-touch-icon.png',
    is_evergreen: true,
    kind: 'guide',
  }, {
    dryRun: true,
    preferVerticalImage: false,
    env: {
      PINTEREST_ACCESS_TOKEN: 'token',
      PINTEREST_BOARD_ID: 'planning-board',
      PINTEREST_BOARD_DINING: 'dining-board',
      SITE_URL: 'https://thefloridabuzz.com',
    },
  });
  assert.equal(result.status, 'dry_run');
  assert.equal(result.boardId, 'dining-board');
  assert.match(result.link, /utm_source=pinterest/);
});

test('homepage head includes Pinterest domain verification meta', () => {
  const header = fs.readFileSync(path.join(__dirname, '../views/partials/header.ejs'), 'utf8');
  assert.match(header, /<meta name="p:domain_verify" content="7f176fa7f8cdc478354ee286f0c9b8eb"\s*\/>/);
});

test('posting paths use shared Pinterest publish helpers', () => {
  const root = path.join(__dirname, '..');
  const files = [
    'scripts/automate.js',
    'scripts/generate-guide.js',
    'scripts/promo-feature-post.js',
    'scripts/social-channel-boost.js',
    'scripts/submit-review.js',
    'lib/crossPostSocial.js',
    'lib/reels/publish.js',
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.match(src, /pinterestPublish|pinterestEligibility|resolvePinterestBoardId|publishArticlePin/, rel);
  }
  const city = fs.readFileSync(path.join(root, 'scripts/city-roundup.js'), 'utf8');
  assert.match(city, /platforms:\s*\['instagram',\s*'threads'\]/);
});
