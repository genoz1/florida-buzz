const test = require('node:test');
const assert = require('node:assert/strict');
const {
  aiContentSchedulesEnabled,
  FACEBOOK_FEED_DRAIN_CRONS,
  getScheduleFlags,
  hasRequiredConfig,
  shouldScheduleAI,
} = require('../lib/scheduleConfig');

test('missing AI_CONTENT_SCHEDULES_ENABLED keeps AI schedules disabled', () => {
  const env = { OPENAI_API_KEY: 'configured' };
  assert.equal(aiContentSchedulesEnabled(env), false);
  assert.equal(shouldScheduleAI(env), false);
});

test('AI_CONTENT_SCHEDULES_ENABLED=false keeps AI schedules disabled', () => {
  const env = { AI_CONTENT_SCHEDULES_ENABLED: 'false', OPENAI_API_KEY: 'configured' };
  assert.equal(aiContentSchedulesEnabled(env), false);
  assert.equal(shouldScheduleAI(env), false);
});

test('AI_CONTENT_SCHEDULES_ENABLED=true enables AI schedules only when requirements exist', () => {
  const enabled = { AI_CONTENT_SCHEDULES_ENABLED: 'true', OPENAI_API_KEY: 'configured' };
  const missingKey = { AI_CONTENT_SCHEDULES_ENABLED: 'true' };
  assert.equal(aiContentSchedulesEnabled(enabled), true);
  assert.equal(shouldScheduleAI(enabled), true);
  assert.equal(shouldScheduleAI(missingKey), false);
});

test('OPENAI_API_KEY alone cannot enable AI schedules', () => {
  assert.equal(shouldScheduleAI({ OPENAI_API_KEY: 'configured' }), false);
});

test('AI social schedules also require their existing Facebook configuration', () => {
  const base = { AI_CONTENT_SCHEDULES_ENABLED: 'true', OPENAI_API_KEY: 'configured' };
  assert.equal(shouldScheduleAI(base, ['OPENAI_API_KEY', 'FB_PAGE_ID', 'FB_PAGE_ACCESS_TOKEN']), false);
  assert.equal(shouldScheduleAI({ ...base, FB_PAGE_ID: 'page', FB_PAGE_ACCESS_TOKEN: 'token' }, ['OPENAI_API_KEY', 'FB_PAGE_ID', 'FB_PAGE_ACCESS_TOKEN']), true);
});

test('non-AI schedules remain independent of the AI gate', () => {
  const env = {
    AI_CONTENT_SCHEDULES_ENABLED: 'false',
    RESEND_API_KEY: 'configured',
    ALERT_EMAIL_TO: 'configured',
    FB_PAGE_ID: 'configured',
    FB_PAGE_ACCESS_TOKEN: 'configured',
  };
  assert.equal(hasRequiredConfig(env, ['RESEND_API_KEY']), true);
  assert.equal(hasRequiredConfig(env, ['RESEND_API_KEY', 'ALERT_EMAIL_TO']), true);
  assert.equal(hasRequiredConfig(env, ['FB_PAGE_ID', 'FB_PAGE_ACCESS_TOKEN']), true);
});

test('Facebook Buzz reconciliation remains off until explicitly enabled after Meta approval', () => {
  const base = { BUZZ_BOARD_ENABLED: 'true', FB_PAGE_ACCESS_TOKEN: 'configured' };
  assert.equal(getScheduleFlags(base).facebookBuzzCommentSync, false);
  assert.equal(getScheduleFlags({ ...base, FACEBOOK_BUZZ_COMMENT_SYNC_ENABLED: 'true' }).facebookBuzzCommentSync, true);
});

test('server schedule map disables every AI group by default while preserving non-AI groups', () => {
  const env = {
    OPENAI_API_KEY: 'configured',
    RESEND_API_KEY: 'configured',
    ALERT_EMAIL_TO: 'configured',
    FB_PAGE_ID: 'configured',
    FB_PAGE_ACCESS_TOKEN: 'configured',
  };
  const flags = getScheduleFlags(env);
  assert.deepEqual({
    articleAutomation: flags.articleAutomation,
    evergreenGuides: flags.evergreenGuides,
    cityRoundups: flags.cityRoundups,
    engagementPosts: flags.engagementPosts,
    diningDirectoryResearch: flags.diningDirectoryResearch,
    featurePromoCaptions: flags.featurePromoCaptions,
    imageRepair: flags.imageRepair,
  }, {
    articleAutomation: false,
    evergreenGuides: false,
    cityRoundups: false,
    engagementPosts: false,
    diningDirectoryResearch: false,
    featurePromoCaptions: false,
    imageRepair: false,
  });
  assert.equal(flags.newsletter, true);
  assert.equal(flags.standardPromo, true);
  assert.equal(flags.postHealthCheck, true);
});

test('server schedule map enables every configured AI group only with an explicit true gate', () => {
  const flags = getScheduleFlags({
    AI_CONTENT_SCHEDULES_ENABLED: 'true',
    OPENAI_API_KEY: 'configured',
    FB_PAGE_ID: 'configured',
    FB_PAGE_ACCESS_TOKEN: 'configured',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_KEY: 'configured',
  });
  assert.equal(flags.articleAutomation, true);
  assert.equal(flags.evergreenGuides, true);
  assert.equal(flags.cityRoundups, true);
  assert.equal(flags.engagementPosts, true);
  assert.equal(flags.diningDirectoryResearch, true);
  assert.equal(flags.featurePromoCaptions, true);
  assert.equal(flags.imageRepair, true);
  assert.equal(flags.facebookParkReel, false);
});

test('Facebook park Reel schedule stays off until FB_PARK_REEL_ENABLED=true', () => {
  const base = {
    FB_PAGE_ID: 'configured',
    FB_PAGE_ACCESS_TOKEN: 'configured',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_KEY: 'configured',
  };
  assert.equal(getScheduleFlags(base).facebookParkReel, false);
  assert.equal(getScheduleFlags({ ...base, FB_PARK_REEL_ENABLED: 'true' }).facebookParkReel, true);
});

test('Facebook feed drain is on whenever FB + Supabase credentials exist', () => {
  assert.equal(getScheduleFlags({}).facebookFeedDrain, false);
  assert.equal(getScheduleFlags({
    FB_PAGE_ID: 'configured',
    FB_PAGE_ACCESS_TOKEN: 'configured',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_KEY: 'configured',
  }).facebookFeedDrain, true);
});

test('social channel boost turns on with Supabase plus any non-Facebook publisher', () => {
  assert.equal(getScheduleFlags({}).socialChannelBoost, false);
  assert.equal(getScheduleFlags({
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_KEY: 'configured',
  }).socialChannelBoost, false);
  assert.equal(getScheduleFlags({
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_KEY: 'configured',
    INSTAGRAM_USER_ID: 'ig',
    INSTAGRAM_ACCESS_TOKEN: 'token',
  }).socialChannelBoost, true);
});

test('Facebook tips boost turns on only when tips Page + Supabase are configured', () => {
  assert.equal(getScheduleFlags({}).facebookTipsBoost, false);
  assert.equal(getScheduleFlags({
    FB_TIPS_PAGE_ID: 'tips',
    FB_TIPS_PAGE_ACCESS_TOKEN: 'token',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_KEY: 'configured',
  }).facebookTipsBoost, true);
  assert.equal(getScheduleFlags({
    FB_TIPS_PAGE_ID: 'tips',
    FB_TIPS_PAGE_ACCESS_TOKEN: 'token',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_KEY: 'configured',
    FB_TIPS_PAGE_ENABLED: 'false',
  }).facebookTipsBoost, false);
});

test('Facebook feed drain crons cover ~15 minute daytime slots without automate hours', () => {
  assert.equal(FACEBOOK_FEED_DRAIN_CRONS.length, 3);
  assert.deepEqual(
    FACEBOOK_FEED_DRAIN_CRONS.map((entry) => entry.cron).sort(),
    ['0 7-10,12-14,16-18,20-23 * * *', '15,45 7-22 * * *', '30 7-22 * * *'].sort()
  );
  const joined = FACEBOOK_FEED_DRAIN_CRONS.map((entry) => entry.cron).join(' ');
  // Must not collide with article automate at 6 / 11 / 15 / 19 on the hour.
  // Note: minute lists may contain "15" (as :15), so only check hour tokens carefully.
  assert.doesNotMatch(joined, /(^|[\s,-])6([\s,-]|$)/);
  assert.doesNotMatch(joined, /(^|[\s,-])11([\s,-]|$)/);
  assert.doesNotMatch(joined, /(^|[\s,-])19([\s,-]|$)/);
  // Automate 3pm (:00) — hour 15 must not appear in the :00 cron hour list.
  const topOfHour = FACEBOOK_FEED_DRAIN_CRONS.find((entry) => entry.cron.startsWith('0 ')).cron;
  assert.doesNotMatch(topOfHour, /(^|[\s,-])15([\s,-]|$)/);
});
