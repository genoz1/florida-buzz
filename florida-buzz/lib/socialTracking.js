'use strict';

// Apply at publication, not on site navigation: internal links must not reset acquisition.
// Article links publish as short /go/s/{code}/{slug} redirects; UTMs are applied on click.
const SOCIAL_ACCOUNTS = Object.freeze({
  facebook: { source: 'facebook', campaign: 'florida_buzz', code: 'fb' },
  'facebook-tips': { source: 'facebook', campaign: 'disney_world_tips_daily', code: 'fbt' },
  instagram: { source: 'instagram', campaign: 'florida_buzz', code: 'ig' },
  threads: { source: 'threads', campaign: 'florida_buzz', code: 'th' },
  pinterest: { source: 'pinterest', campaign: 'disney_world_tips_daily', code: 'pin' },
  youtube: { source: 'youtube', campaign: 'florida_buzz', code: 'yt' },
});

const SHORT_CODE_TO_ACCOUNT = Object.freeze(
  Object.fromEntries(Object.entries(SOCIAL_ACCOUNTS).map(([account, cfg]) => [cfg.code, account]))
);

function siteBase(env = process.env) {
  return String(env.SITE_URL || 'https://thefloridabuzz.com').replace(/\/$/, '');
}

function shortStoryUrl(account, slug, env = process.env) {
  const config = SOCIAL_ACCOUNTS[account];
  const clean = String(slug || '').replace(/^\/+/, '').toLowerCase();
  if (!config?.code || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(clean)) return null;
  return `${siteBase(env)}/go/s/${config.code}/${clean}`;
}

function accountFromShortCode(code) {
  return SHORT_CODE_TO_ACCOUNT[String(code || '').toLowerCase()] || null;
}

/** CTA line shown in captions — platforms cannot do HTML "click here" hyperlinks. */
function clickHereStoryLine(url, { kind = 'story' } = {}) {
  const href = String(url || '').trim();
  if (!href) return '';
  const label = kind === 'guide' || kind === 'tip'
    ? 'Click here for the full tip'
    : kind === 'buzz_board'
      ? 'Click here to join the chat'
      : 'Click here for the full story';
  return `${label}:\n${href}`;
}

function trackSocialUrl(value, { account, content = null, env = process.env } = {}) {
  const config = SOCIAL_ACCOUNTS[account];
  if (!value || !config) return value;
  try {
    const url = new URL(value);
    const site = new URL(siteBase(env));
    const hosts = new Set(['thefloridabuzz.com', 'www.thefloridabuzz.com', site.hostname]);
    if (!['https:', 'http:'].includes(url.protocol) || !hosts.has(url.hostname)) return value;
    if (url.username || url.password || /^\/(?:admin|api|integrations)(?:\/|$)/i.test(url.pathname)) return value;
    // Short profile / story redirects already encode the account; never overwrite.
    if (url.pathname.startsWith('/go/social/') || url.pathname.startsWith('/go/s/')) return value;

    const articleMatch = url.pathname.match(/^\/article\/([a-z0-9-]+)\/?$/i);
    if (articleMatch) {
      const slug = String(content || articleMatch[1]).slice(0, 80);
      return shortStoryUrl(account, slug, env) || value;
    }

    url.searchParams.set('utm_source', config.source);
    url.searchParams.set('utm_medium', 'organic_social');
    url.searchParams.set('utm_campaign', config.campaign);
    const key = content || url.searchParams.get('utm_content')
      || url.pathname.split('/').filter(Boolean).pop() || 'homepage';
    url.searchParams.set('utm_content', String(key).slice(0, 80));
    return url.toString();
  } catch {
    return value;
  }
}

function trackSocialText(value, options) {
  if (typeof value !== 'string') return value;
  return value.replace(/https?:\/\/[^\s<>"']+/gi, (match) => {
    const suffix = match.match(/[.,!?;:)\]}]+$/)?.[0] || '';
    const url = suffix ? match.slice(0, -suffix.length) : match;
    return trackSocialUrl(url, options) + suffix;
  });
}

// Threads counts emoji bytes toward its limit. Shorten prose, never a destination URL.
function fitSocialText(value, maxBytes) {
  if (typeof value !== 'string' || Buffer.byteLength(value) <= maxBytes) return value;
  const links = [...new Set(value.match(/https?:\/\/[^\s<>"']+/gi) || [])];
  const footer = links.length ? '\n\n' + links.join('\n') : '';
  const budget = maxBytes - Buffer.byteLength(footer) - Buffer.byteLength('…');
  if (budget < 1) throw new Error('Social destination URLs exceed the post length limit');
  const body = value.replace(/https?:\/\/[^\s<>"']+/gi, '').trim();
  let shortened = '';
  for (const { segment } of new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(body)) {
    if (Buffer.byteLength(shortened + segment) > budget) break;
    shortened += segment;
  }
  return shortened.trimEnd() + '…' + footer;
}

function facebookTrackingAccount({ pageKey, logPlatform, pageId, env = process.env } = {}) {
  return pageKey === 'tips' || logPlatform === 'facebook_tips'
    || (pageId && env.FB_TIPS_PAGE_ID && String(pageId) === String(env.FB_TIPS_PAGE_ID))
    ? 'facebook-tips' : 'facebook';
}

function socialProfileDestination(account, env = process.env) {
  if (!Object.hasOwn(SOCIAL_ACCOUNTS, account)) return null;
  return trackSocialUrl(`${siteBase(env)}/`, {
    account, content: 'profile', env,
  });
}

/** Destination for /go/s/:code/:slug — article path with account UTMs. */
function shortStoryDestination(code, slug, env = process.env) {
  const account = accountFromShortCode(code);
  const clean = String(slug || '').toLowerCase();
  if (!account || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(clean)) return null;
  const config = SOCIAL_ACCOUNTS[account];
  const destination = new URL(`/article/${clean}`, siteBase(env));
  destination.searchParams.set('utm_source', config.source);
  destination.searchParams.set('utm_medium', 'organic_social');
  destination.searchParams.set('utm_campaign', config.campaign);
  destination.searchParams.set('utm_content', clean.slice(0, 80));
  return destination;
}

// Preserve acquisition labels across legacy short links, without forwarding arbitrary queries.
function forwardSocialTracking(destination, query = {}) {
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']) {
    if (typeof query[key] === 'string' && /^[a-z0-9_\-]{1,80}$/i.test(query[key])) {
      destination.searchParams.set(key, query[key]);
    }
  }
  return destination;
}

module.exports = {
  SOCIAL_ACCOUNTS,
  SHORT_CODE_TO_ACCOUNT,
  accountFromShortCode,
  clickHereStoryLine,
  trackSocialUrl,
  trackSocialText,
  fitSocialText,
  facebookTrackingAccount,
  shortStoryDestination,
  shortStoryUrl,
  socialProfileDestination,
  forwardSocialTracking,
};
