'use strict';

/**
 * Shared Instagram / Threads / Pinterest posting for non-Facebook channels.
 * Used by guides, promos, engagement, city roundups, and the daily boost job.
 * Failures are logged per-platform and never throw — callers keep going.
 */

const { createPin } = require('./pinterest');
const { createPost: createInstagramPost } = require('./instagram');
const { createPost: createThreadsPost } = require('./threads');
const {
  normalizePinCopy,
  toInstagramCaption,
  toThreadsPost,
} = require('./socialCopy');

const SITE_URL = () => (process.env.SITE_URL || 'https://thefloridabuzz.com').replace(/\/$/, '');

/** Fallback still when a post has no article photo (brand / engagement). */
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
  const pin = normalizePinCopy({
    pin_title: pinTitle || title || 'Florida Buzz',
    pin_description: pinDescription || fbCaption || title || 'Fresh Florida travel tips from The Florida Buzz.',
    category,
    title,
  });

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
    if (dryRun) {
      console.log(`  [dry-run] Would create Pin: "${pin.pin_title}"`);
      results.pinterest = 'dry_run';
    } else if (!process.env.PINTEREST_ACCESS_TOKEN || !process.env.PINTEREST_BOARD_ID) {
      console.log('  [skip] Pinterest — credentials not set.');
      results.pinterest = 'not_configured';
    } else if (!photo) {
      console.log('  [skip] Pinterest — no image.');
      results.pinterest = 'no_image';
    } else {
      try {
        await createPin({
          imageUrl: photo,
          title: pin.pin_title,
          description: pin.pin_description,
          link: articleUrl,
        });
        results.pinterest = 'posted';
        console.log('  Pinterest: posted.');
      } catch (err) {
        results.pinterest = 'failed';
        console.error(`  [error] Pinterest post failed: ${err.message}`);
      }
    }
  }

  return results;
}

module.exports = {
  brandSocialImageUrl,
  crossPostToOtherChannels,
};
