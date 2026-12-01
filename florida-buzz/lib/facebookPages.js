'use strict';

/**
 * Dual Facebook Page routing for Florida Buzz.
 *
 * - main  → Florida Buzz (news, brand, site tools, non-Disney tips/guides)
 * - tips  → Disney World Tips Daily — Walt Disney World tips/guides only
 *
 * Until FB_TIPS_PAGE_ID + FB_TIPS_PAGE_ACCESS_TOKEN are set, everything
 * keeps posting to the main Florida Buzz Page (no behavior change).
 */

const { COMMENT_CTA_RE, stripStorySuffix } = require('./socialCopy');
const {
  EXCLUDE_RE: NON_WDW_EXCLUDE_RE,
  WDW_SIGNAL_RE,
  contentHaystack,
} = require('./pinterestEligibility');

const TIPS_PAGE_DEFAULT_NAME = 'Disney World Tips Daily';

const TIP_CONTENT_RE =
  /\b(tips?|tricks?|how[\s-]?to|guide|hack|planning|itinerary|rope\s*drop|genie\+|lightning\s*lane|packing|checklist|strategy|etiquette)\b/i;

const NEWS_BRAND_OPENER_RE =
  /^(here'?s\s+(?:another|the\s+latest)\s+.+?\s+from\s+the\s+florida\s+buzz[.!]?\s*)/i;

function envFlag(name, env = process.env) {
  const raw = env[name];
  return raw === 'true' || raw === '1';
}

function tipsPageConfigured(env = process.env) {
  return Boolean(env.FB_TIPS_PAGE_ID && env.FB_TIPS_PAGE_ACCESS_TOKEN);
}

function tipsPageEnabled(env = process.env) {
  if (!tipsPageConfigured(env)) return false;
  // On by default once credentials exist; set FB_TIPS_PAGE_ENABLED=false to pause.
  if (env.FB_TIPS_PAGE_ENABLED === 'false' || env.FB_TIPS_PAGE_ENABLED === '0') return false;
  return true;
}

function tipsPageDisplayName(env = process.env) {
  return String(env.FB_TIPS_PAGE_NAME || TIPS_PAGE_DEFAULT_NAME).trim() || TIPS_PAGE_DEFAULT_NAME;
}

/**
 * @typedef {'main'|'tips'} FacebookPageKey
 */

/**
 * @param {FacebookPageKey} key
 * @param {NodeJS.ProcessEnv} [env]
 */
function getFacebookPageCredentials(key, env = process.env) {
  if (key === 'tips') {
    return {
      key: 'tips',
      label: tipsPageDisplayName(env),
      pageId: env.FB_TIPS_PAGE_ID || null,
      accessToken: env.FB_TIPS_PAGE_ACCESS_TOKEN || null,
      logPlatform: 'facebook_tips',
      configured: tipsPageConfigured(env),
    };
  }
  return {
    key: 'main',
    label: 'Florida Buzz',
    pageId: env.FB_PAGE_ID || null,
    accessToken: env.FB_PAGE_ACCESS_TOKEN || null,
    logPlatform: 'facebook',
    configured: Boolean(env.FB_PAGE_ID && env.FB_PAGE_ACCESS_TOKEN),
  };
}

/**
 * Tippy shape only (guide / tips wording). Does NOT imply Disney World.
 * Evergreen alone is not enough — callers must also pass Disney eligibility
 * before routing to Disney World Tips Daily.
 */
function looksLikeTipContent(content = {}) {
  if (content.kind === 'guide' || content.contentKind === 'guide') return true;
  if (content.kind === 'tips_boost' || content.contentKind === 'tips_boost') return true;
  const hay = [
    content.slug,
    content.title,
    content.dek,
    content.fb_caption,
    content.caption,
    content.category,
  ].filter(Boolean).join(' ');
  return TIP_CONTENT_RE.test(hay);
}

/**
 * Disney World Tips Daily gate: WDW signal required; Universal / SeaWorld /
 * cruises / beaches / space / Disneyland etc. never qualify.
 * Engagement this-or-that posts are Disney-authored when the tips Page is live.
 */
function isDisneyWorldTipsEligible(content = {}) {
  const kind = String(content.kind || content.contentKind || '').toLowerCase();
  const hay = contentHaystack(content);

  if (NON_WDW_EXCLUDE_RE.test(hay)) return false;

  // Reaction posts for the tips community are generated as Disney park choices.
  if (kind === 'engagement') return true;

  if (WDW_SIGNAL_RE.test(hay)) return true;

  // Soft Disney mention without full WDW park list (still not Universal/cruise).
  if (/\bdisney\b/i.test(hay) && !/\b(cruise|land|anaheim)\b/i.test(hay)) {
    return TIP_CONTENT_RE.test(hay) || kind === 'tip_reel' || kind === 'tips_boost' || kind === 'guide';
  }

  return false;
}

/**
 * Decide which Facebook Page(s) should receive this content.
 * Returns one or more page keys. Unknown / unconfigured tips falls back to main.
 * Non-Disney tip/guide content always stays on Florida Buzz.
 *
 * @returns {FacebookPageKey[]}
 */
function resolveFacebookPageTargets(content = {}, env = process.env) {
  if (!tipsPageEnabled(env)) return ['main'];

  const explicit = String(content.pageTarget || content.facebookPage || '').toLowerCase();
  if (explicit === 'main') return ['main'];
  if (explicit === 'tips') {
    return isDisneyWorldTipsEligible(content) ? ['tips'] : ['main'];
  }

  const kind = String(content.kind || content.contentKind || '').toLowerCase();
  const tippyKind = ['engagement', 'tip_reel', 'guide', 'tips_boost'].includes(kind);
  if ((tippyKind || looksLikeTipContent(content)) && isDisneyWorldTipsEligible(content)) {
    return ['tips'];
  }

  // News, brand, newsletter, city roundups, non-Disney guides, disney-news reels → Florida Buzz.
  return ['main'];
}

/**
 * Resolve credential objects for posting (skips unconfigured targets).
 */
function resolveFacebookPageConfigs(content = {}, env = process.env) {
  return resolveFacebookPageTargets(content, env)
    .map((key) => getFacebookPageCredentials(key, env))
    .filter((page) => page.configured && page.pageId && page.accessToken);
}

/**
 * Strip news-brand framing so the Tips Page reads like a tips community,
 * not a Florida Buzz press page. Keep the useful tip text.
 */
function scrubTipsPageBody(message = '') {
  let body = stripStorySuffix(message);
  body = body
    .replace(NEWS_BRAND_OPENER_RE, '')
    .replace(/\bfrom The Florida Buzz\b/gi, '')
    .replace(/\bThe Florida Buzz\s*[—–-]\s*/gi, '')
    .replace(/\bHere's another ([^.!\n]+?) tip from The Florida Buzz\b/gi, 'Disney tip')
    .replace(/\bHere's the latest Disney news from The Florida Buzz\b/gi, 'Disney update')
    .replace(/\bFollow Florida Buzz\.?\b/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return body;
}

const TIP_ENGAGE_RE =
  /\b(would you|save this|try this|worth it|react|tap |comment|agree|what do you|what would you)\b/i;

/**
 * Tip-page caption: community tips voice + short "Click here" CTA.
 * Platforms cannot HTML-hyperlink the words; the short /go/s URL stays clickable.
 */
function formatTipsPageCaption({ message, link, title } = {}) {
  const { clickHereStoryLine } = require('./socialTracking');
  let body = scrubTipsPageBody(message || title || '');
  if (!body && title) body = String(title).trim();

  if (body && !TIP_ENGAGE_RE.test(body) && !COMMENT_CTA_RE.test(body)) {
    body = `${body}\n\nWould you use this on your next Disney trip?`;
  }

  const url = String(link || '').trim();
  if (!url) return body;
  if (body.includes(url)) return body;
  return `${body}\n\n${clickHereStoryLine(url, { kind: 'tip' })}`;
}

/** First-comment / caption link line for tips Page posts. */
function tipsPageLinkLine(link) {
  const { clickHereStoryLine } = require('./socialTracking');
  const url = String(link || '').trim();
  if (!url) return '';
  return clickHereStoryLine(url, { kind: 'tip' });
}

module.exports = {
  TIPS_PAGE_DEFAULT_NAME,
  TIP_CONTENT_RE,
  formatTipsPageCaption,
  getFacebookPageCredentials,
  isDisneyWorldTipsEligible,
  looksLikeTipContent,
  resolveFacebookPageConfigs,
  resolveFacebookPageTargets,
  scrubTipsPageBody,
  tipsPageConfigured,
  tipsPageDisplayName,
  tipsPageEnabled,
  tipsPageLinkLine,
  envFlag,
};
