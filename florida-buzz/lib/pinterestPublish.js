'use strict';

/**
 * Shared Pinterest publish path for Disney World Tips Daily.
 * Eligibility → duplicate check → board routing → tippy copy → 2:3 image → createPin.
 */

const { createPin, createVideoPin, normalizePinCopy } = require('./pinterest');
const { evaluatePinterestEligibility } = require('./pinterestEligibility');
const { resolvePinterestBoardId, planningBoardId } = require('./pinterestBoards');
const { createPinterestPinImageUrl } = require('./pinterestPinImage');
const { supabase, storeGeneratedImage } = require('./supabase');

const { trackSocialUrl } = require('./socialTracking');

const DEFAULT_COOLDOWN_DAYS = 30;

function siteUrl(env = process.env) {
  return String(env.SITE_URL || 'https://thefloridabuzz.com').replace(/\/$/, '');
}

function pinterestArticleLink(slug, env = process.env, { contentKey = null } = {}) {
  const base = siteUrl(env);
  const path = slug ? `${base}/article/${String(slug).replace(/^\/+/, '')}` : base;
  try {
    const url = new URL(path);
    url.searchParams.set('utm_source', 'pinterest');
    url.searchParams.set('utm_medium', 'organic_social');
    url.searchParams.set('utm_campaign', 'disney_world_tips_daily');
    url.searchParams.set('utm_content', String(contentKey || slug || 'pin').slice(0, 80));
    return url.toString();
  } catch {
    return path;
  }
}

function pinterestConfigured(env = process.env) {
  const hasToken = Boolean(env.PINTEREST_ACCESS_TOKEN)
    || Boolean(env.PINTEREST_REFRESH_TOKEN && env.PINTEREST_APP_ID && env.PINTEREST_APP_SECRET);
  return hasToken && Boolean(planningBoardId(env));
}

function extractSlugFromPostDetail(detail = '') {
  const text = String(detail || '');
  const match = text.match(/\/article\/([a-z0-9-]+)/i)
    || text.match(/\[link:[^\]]*\/article\/([a-z0-9-]+)/i)
    || text.match(/\bslug:([a-z0-9-]+)\b/i);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Independent per-platform duplicate check for Pinterest.
 */
async function wasRecentlyPinned(slug, {
  days = DEFAULT_COOLDOWN_DAYS,
  client = supabase,
  now = Date.now(),
} = {}) {
  const needle = String(slug || '').toLowerCase().trim();
  if (!needle || !client) return false;
  const since = new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await client
    .from('post_log')
    .select('detail')
    .eq('platform', 'pinterest')
    .eq('status', 'success')
    .gte('created_at', since)
    .limit(300);
  if (error || !Array.isArray(data)) return false;
  return data.some((row) => extractSlugFromPostDetail(row.detail) === needle);
}

function buildPinCopy(content = {}) {
  const title = String(content.pin_title || content.title || '').trim();
  const description = String(
    content.pin_description || content.fb_caption || content.dek || content.title || ''
  ).trim();
  return normalizePinCopy({
    pin_title: title,
    pin_description: description,
    category: content.category || 'theme-parks',
    title: content.title,
    disneyTipsMode: true,
  });
}

function isBrandFallbackImage(url = '') {
  return /youtube-like-subscribe\.png/i.test(String(url || ''));
}

/**
 * Publish one eligible article/guide Pin. Never throws for skip reasons.
 * @returns {Promise<{ status: string, reason?: string, boardId?: string|null, link?: string }>}
 */
async function publishArticlePin(content = {}, {
  dryRun = false,
  env = process.env,
  createPinFn = createPin,
  skipDuplicateCheck = false,
  cooldownDays = DEFAULT_COOLDOWN_DAYS,
  preferVerticalImage = true,
  fetchImpl = fetch,
} = {}) {
  const eligibility = evaluatePinterestEligibility(content);
  if (!eligibility.ok) {
    return { status: 'skipped', reason: eligibility.reason, detail: eligibility.detail };
  }

  if (!dryRun && !pinterestConfigured(env)) {
    return { status: 'skipped', reason: 'not_configured' };
  }

  const slug = content.slug || null;
  if (slug && !skipDuplicateCheck && !dryRun) {
    const dup = await wasRecentlyPinned(slug, { days: cooldownDays });
    if (dup) {
      return { status: 'skipped', reason: 'duplicate', detail: `Already pinned within ${cooldownDays}d` };
    }
  }

  const boardId = resolvePinterestBoardId(content, env) || (dryRun ? 'planning' : null);
  if (!boardId) {
    return { status: 'skipped', reason: 'no_board' };
  }

  const pin = buildPinCopy(content);
  const link = trackSocialUrl(content.link
    || (slug ? pinterestArticleLink(slug, env) : pinterestArticleLink(null, env, {
      contentKey: content.topic || content.path || 'tool',
    })), { account: 'pinterest', env });

  let imageUrl = content.imageUrl || content.image_url || null;
  if (isBrandFallbackImage(imageUrl)) imageUrl = null;

  if (preferVerticalImage && !dryRun) {
    try {
      const vertical = await createPinterestPinImageUrl({
        headline: pin.pin_title || content.title,
        sourceImageUrl: imageUrl,
        slug: slug || content.topic || 'pin',
        storeGeneratedImage,
        fetchImpl,
      });
      if (vertical) imageUrl = vertical;
    } catch (err) {
      console.error(`  [warn] Pinterest pin image render failed: ${err.message}`);
    }
  }

  if (!imageUrl) {
    return { status: 'skipped', reason: 'no_image' };
  }

  if (dryRun) {
    console.log(`  [dry-run] Would create Pin on board ${boardId}: "${pin.pin_title}" → ${link}`);
    return { status: 'dry_run', boardId, link, title: pin.pin_title };
  }

  try {
    await createPinFn({
      imageUrl,
      title: pin.pin_title,
      description: pin.pin_description,
      link,
      boardId,
    }, { env, fetchImpl });
    return { status: 'posted', boardId, link, title: pin.pin_title };
  } catch (err) {
    console.error(`  [error] Pinterest post failed: ${err.message}`);
    return { status: 'failed', reason: 'api_error', detail: err.message, boardId, link };
  }
}

/**
 * Video Pins (guide Reels) — eligibility + board routing + duplicate check.
 */
async function publishGuideReelPin(content = {}, {
  videoUrl,
  coverImageUrl,
  dryRun = false,
  env = process.env,
  createVideoPinFn = createVideoPin,
  skipDuplicateCheck = false,
} = {}) {
  const eligibility = evaluatePinterestEligibility(content);
  if (!eligibility.ok) {
    return { status: 'skipped', reason: eligibility.reason };
  }
  if (!pinterestConfigured(env)) {
    return { status: 'skipped', reason: 'not_configured' };
  }
  const slug = content.slug || null;
  if (slug && !skipDuplicateCheck) {
    const dup = await wasRecentlyPinned(slug);
    if (dup) return { status: 'skipped', reason: 'duplicate' };
  }
  const boardId = resolvePinterestBoardId(content, env);
  if (!boardId) return { status: 'skipped', reason: 'no_board' };
  const pin = buildPinCopy(content);
  const link = trackSocialUrl(content.link || pinterestArticleLink(slug, env), { account: 'pinterest', env });

  if (dryRun) {
    return { status: 'dry_run', boardId, link };
  }

  await createVideoPinFn({
    videoUrl,
    coverImageUrl,
    title: pin.pin_title,
    description: pin.pin_description,
    link,
    boardId,
  }, { env });
  return { status: 'posted', boardId, link };
}

module.exports = {
  DEFAULT_COOLDOWN_DAYS,
  buildPinCopy,
  extractSlugFromPostDetail,
  pinterestArticleLink,
  pinterestConfigured,
  publishArticlePin,
  publishGuideReelPin,
  wasRecentlyPinned,
};
