'use strict';

/**
 * Shared Instagram / Threads / Pinterest posting for non-Facebook channels.
 * Used by guides, promos, engagement, city roundups, and the daily boost job.
 * Failures are logged per-platform and never throw — callers keep going.
 *
 * Pinterest uses the shared Disney World Tips Daily publish path
 * (eligibility, board routing, duplicates, tippy copy, 2:3 images).
 */

const { createPost: createInstagramPost } = require('./instagram');
const { createPost: createThreadsPost } = require('./threads');
const {
  toInstagramCaption,
  toThreadsPost,
} = require('./socialCopy');
const { publishArticlePin, wasRecentlyPinned } = require('./pinterestPublish');

const SITE_URL = () => (process.env.SITE_URL || 'https://thefloridabuzz.com').replace(/\/$/, '');

/** Fallback still when a post has no article photo (brand / engagement). Not used for Pinterest. */
function brandSocialImageUrl(siteUrl = SITE_URL()) {
  return `${siteUrl}/images/youtube-like-subscribe.png`;
}

/**
 * @param {object} opts
 * @param {string} opts.slug
 * @param {string} [opts.title]
 * @param {string} [opts.category]
 * @param {string} [opts.fbCaption]
 * @param {string} [opts.imageUrl]
 * @param {string} [opts.pinTitle]
 * @param {string} [opts.pinDescription]
 * @param {string} [opts.instagramCaption] — override full IG caption
 * @param {string} [opts.threadsText] — override full Threads text
 * @param {boolean} [opts.dryRun]
 * @param {string[]} [opts.platforms]
 * @param {string} [opts.kind]
 * @param {string} [opts.topic]
 * @param {string} [opts.path]
 * @param {boolean} [opts.is_evergreen]
 * @param {boolean} [opts.dek]
 */
async function crossPostToOtherChannels({
  slug = null,
  title = null,
  category = null,
  fbCaption = null,
  imageUrl = null,
  pinTitle = null,
  pinDescription = null,
  instagramCaption = null,
  threadsText = null,
  dryRun = false,
  platforms = ['instagram', 'threads', 'pinterest'],
  kind = null,
  topic = null,
  path = null,
  dek = null,
  is_evergreen = null,
} = {}) {
  const site = SITE_URL();
  const articleUrl = slug ? `${site}/article/${slug}` : site;
  const photo = imageUrl || brandSocialImageUrl(site);
  const wanted = new Set(platforms);
  const results = { instagram: 'skipped', threads: 'skipped', pinterest: 'skipped' };

  const igCaption = instagramCaption
    || toInstagramCaption(fbCaption || title || 'Florida Buzz', category, articleUrl);
  const thText = threadsText
    || toThreadsPost(fbCaption || title || 'More at TheFloridaBuzz.com', articleUrl);

  if (wanted.has('instagram')) {
    if (dryRun) {
      console.log(`  [dry-run] Would post to Instagram: "${String(igCaption).slice(0, 120)}"`);
      results.instagram = 'dry_run';
    } else if (!process.env.INSTAGRAM_USER_ID) {
      console.log('  [skip] Instagram — INSTAGRAM_USER_ID not set.');
      results.instagram = 'not_configured';
    } else {
      try {
        await createInstagramPost({ imageUrl: photo, caption: igCaption });
        results.instagram = 'posted';
        console.log('  Instagram: posted.');
      } catch (err) {
        results.instagram = 'failed';
        console.error(`  [error] Instagram post failed: ${err.message}`);
      }
    }
  }

  if (wanted.has('threads')) {
    if (dryRun) {
      console.log(`  [dry-run] Would post to Threads: "${String(thText).slice(0, 120)}"`);
      results.threads = 'dry_run';
    } else if (!process.env.THREADS_USER_ID) {
      console.log('  [skip] Threads — THREADS_USER_ID not set.');
      results.threads = 'not_configured';
    } else {
      try {
        await createThreadsPost({ text: thText, imageUrl: photo });
        results.threads = 'posted';
        console.log('  Threads: posted.');
      } catch (err) {
        results.threads = 'failed';
        console.error(`  [error] Threads post failed: ${err.message}`);
      }
    }
  }

  if (wanted.has('pinterest')) {
    // Independent duplicate check — boosts must not re-pin just because IG/Threads need a retry.
    if (slug && !dryRun) {
      const already = await wasRecentlyPinned(slug);
      if (already) {
        console.log(`  [skip] Pinterest — already pinned recently (${slug}).`);
        results.pinterest = 'duplicate';
        return results;
      }
    }

    const pinResult = await publishArticlePin({
      slug,
      title,
      dek,
      category,
      fb_caption: fbCaption,
      pin_title: pinTitle,
      pin_description: pinDescription,
      imageUrl: imageUrl || null,
      kind,
      topic,
      path,
      is_evergreen,
    }, { dryRun });

    results.pinterest = pinResult.status === 'posted'
      ? 'posted'
      : pinResult.status === 'dry_run'
        ? 'dry_run'
        : pinResult.status === 'failed'
          ? 'failed'
          : pinResult.reason || pinResult.status || 'skipped';

    if (results.pinterest === 'posted') {
      console.log(`  Pinterest: posted (${pinResult.boardId || 'board'}).`);
    } else if (results.pinterest === 'dry_run') {
      console.log(`  [dry-run] Would create Pin: "${pinResult.title || title}"`);
    } else {
      console.log(`  [skip] Pinterest — ${results.pinterest}.`);
    }
  }

  return results;
}

module.exports = {
  brandSocialImageUrl,
  crossPostToOtherChannels,
};
