'use strict';

/**
 * Dual Facebook Page routing for Florida Buzz.
 *
 * - main  → Florida Buzz (news, brand, site tools)
 * - tips  → Disney tips community Page (guides / tips & tricks), still linking
 *           to thefloridabuzz.com tip/guide URLs
 *
 * Until FB_TIPS_PAGE_ID + FB_TIPS_PAGE_ACCESS_TOKEN are set, everything
 * keeps posting to the main Florida Buzz Page (no behavior change).
 */

const { COMMENT_CTA_RE, stripStorySuffix } = require('./socialCopy');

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

function looksLikeTipContent(content = {}) {
  if (content.isEvergreen === true || content.is_evergreen === true) return true;
  if (content.kind === 'guide' || content.contentKind === 'guide') return true;
  if (content.pageTarget === 'tips') return true;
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
 * Decide which Facebook Page(s) should receive this content.
 * Returns one or more page keys. Unknown / unconfigured tips falls back to main.
 *
 * @returns {FacebookPageKey[]}
 */
function resolveFacebookPageTargets(content = {}, env = process.env) {
  const explicit = String(content.pageTarget || content.facebookPage || '').toLowerCase();
  if (explicit === 'main' || explicit === 'tips') {
    if (explicit === 'tips' && !tipsPageEnabled(env)) return ['main'];
    return [explicit];
  }

  // Engagement / tip park reels / evergreen guides → tips page when live.
  const kind = String(content.kind || content.contentKind || '').toLowerCase();
  if (['engagement', 'tip_reel', 'guide', 'tips_boost'].includes(kind) || looksLikeTipContent(content)) {
    return tipsPageEnabled(env) ? ['tips'] : ['main'];
  }

  // News, brand, newsletter, city roundups, disney-news reels → Florida Buzz.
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
 * Tip-page caption: community tips voice + soft Florida Buzz tip URL.
 * Example feel: useful tip → quick question → "Full tip:" link
 */
function formatTipsPageCaption({ message, link, title } = {}) {
  let body = scrubTipsPageBody(message || title || '');
  if (!body && title) body = String(title).trim();

  if (body && !TIP_ENGAGE_RE.test(body) && !COMMENT_CTA_RE.test(body)) {
    body = `${body}\n\nWould you use this on your next Disney trip?`;
  }

  const url = String(link || '').trim();
  if (!url) return body;
  if (body.includes(url)) return body;
  // Soft destination line — site brand only at the link, not in the tip voice.
  return `${body}\n\nFull tip:\n${url}`;
}

/** First-comment / caption link line for tips Page posts. */
function tipsPageLinkLine(link) {
  const url = String(link || '').trim();
  if (!url) return '';
  return `Full tip:\n${url}`;
}

module.exports = {
  TIPS_PAGE_DEFAULT_NAME,
  TIP_CONTENT_RE,
  formatTipsPageCaption,
  getFacebookPageCredentials,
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
