'use strict';

// Apply at publication, not on site navigation: internal links must not reset acquisition.
const SOCIAL_ACCOUNTS = Object.freeze({
  facebook: { source: 'facebook', campaign: 'florida_buzz' },
  'facebook-tips': { source: 'facebook', campaign: 'disney_world_tips_daily' },
  instagram: { source: 'instagram', campaign: 'florida_buzz' },
  threads: { source: 'threads', campaign: 'florida_buzz' },
  pinterest: { source: 'pinterest', campaign: 'disney_world_tips_daily' },
  youtube: { source: 'youtube', campaign: 'florida_buzz' },
});

function trackSocialUrl(value, { account, content = null, env = process.env } = {}) {
  const config = SOCIAL_ACCOUNTS[account];
  if (!value || !config) return value;
  try {
    const url = new URL(value);
    const site = new URL(env.SITE_URL || 'https://thefloridabuzz.com');
    const hosts = new Set(['thefloridabuzz.com', 'www.thefloridabuzz.com', site.hostname]);
    if (!['https:', 'http:'].includes(url.protocol) || !hosts.has(url.hostname)) return value;
    if (url.username || url.password || /^\/(?:admin|api|integrations)(?:\/|$)/i.test(url.pathname)) return value;
    // Short profile URLs label themselves when redirected; never overwrite their account.
    if (url.pathname.startsWith('/go/social/')) return value;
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
  return trackSocialUrl((env.SITE_URL || 'https://thefloridabuzz.com').replace(/\/$/, '') + '/', {
    account, content: 'profile', env,
  });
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

module.exports = { SOCIAL_ACCOUNTS, trackSocialUrl, trackSocialText, fitSocialText,
  facebookTrackingAccount, socialProfileDestination, forwardSocialTracking };
