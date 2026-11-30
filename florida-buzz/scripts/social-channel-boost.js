require('dotenv').config();

/**
 * Extra Instagram / Threads / Pinterest posts from recent photo articles.
 * Keeps non-Facebook channels busier without touching the Facebook feed drain.
 *
 * Safety:
 * - At most one story per run
 * - Each platform is checked independently before posting/retrying
 * - Pinterest only for Walt Disney World planning content (shared eligibility)
 * - Requires a real image_url (never like-and-subscribe for Pins)
 *
 *   DRY_RUN=true node scripts/social-channel-boost.js
 *   node scripts/social-channel-boost.js
 */

const { supabase } = require('../lib/supabase');
const { createPost: createInstagramPost } = require('../lib/instagram');
const { createPost: createThreadsPost } = require('../lib/threads');
const {
  toInstagramCaption,
  toThreadsPost,
} = require('../lib/socialCopy');
const { isPinterestEligible } = require('../lib/pinterestEligibility');
const { publishArticlePin, wasRecentlyPinned } = require('../lib/pinterestPublish');

const DRY_RUN = process.env.DRY_RUN === 'true';
const SITE_URL = (process.env.SITE_URL || 'https://thefloridabuzz.com').replace(/\/$/, '');
const LOOKBACK_DAYS = 14;
const COOLDOWN_DAYS = 5;
const PINTEREST_COOLDOWN_DAYS = 30;

async function recentlyPostedSlugs(platform, days = COOLDOWN_DAYS) {
  if (!supabase) return new Set();
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from('post_log')
    .select('detail')
    .eq('platform', platform)
    .eq('status', 'success')
    .gte('created_at', since)
    .limit(200);
  if (error || !Array.isArray(data)) return new Set();
  const slugs = new Set();
  for (const row of data) {
    const detail = String(row.detail || '');
    const match = detail.match(/\/article\/([a-z0-9-]+)/i) || detail.match(/\[link:[^\]]*\/article\/([a-z0-9-]+)/i);
    if (match) slugs.add(match[1].toLowerCase());
  }
  return slugs;
}

/**
 * Prefer a story that still needs at least one channel. Platforms are retried
 * independently — a prior Pinterest success does not block IG/Threads.
 */
async function pickCandidate() {
  if (!supabase) return null;
  const since = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from('articles')
    .select('slug, title, dek, category, fb_caption, image_url, published_at, is_evergreen')
    .not('image_url', 'is', null)
    .gte('published_at', since)
    .order('published_at', { ascending: false })
    .limit(40);
  if (error || !Array.isArray(data) || !data.length) return null;

  const [igRecent, thRecent, pinRecent] = await Promise.all([
    recentlyPostedSlugs('instagram'),
    recentlyPostedSlugs('threads'),
    recentlyPostedSlugs('pinterest', PINTEREST_COOLDOWN_DAYS),
  ]);

  const scored = data
    .filter((row) => row.image_url && row.slug)
    .map((row) => {
      const slug = String(row.slug).toLowerCase();
      const needsIg = !igRecent.has(slug);
      const needsTh = !thRecent.has(slug);
      const pinEligible = isPinterestEligible({
        ...row,
        kind: row.is_evergreen ? 'guide' : 'news',
      });
      const needsPin = pinEligible && !pinRecent.has(slug);
      const missing = [needsIg, needsTh, needsPin].filter(Boolean).length;
      return {
        row,
        slug,
        missing,
        needsIg,
        needsTh,
        needsPin,
      };
    })
    .filter((entry) => entry.missing >= 1)
    .sort((a, b) => b.missing - a.missing || String(b.row.published_at).localeCompare(String(a.row.published_at)));

  return scored[0] || null;
}

async function run() {
  console.log(`=== Social channel boost (IG/Threads/Pinterest) — ${new Date().toISOString()} ===`);
  if (DRY_RUN) console.log('DRY RUN: nothing will be posted.\n');

  const pick = await pickCandidate();
  if (!pick) {
    console.log('  [skip] No recent photo article needs a non-Facebook boost.');
    console.log('\n=== Run complete ===');
    return { skipped: true, reason: 'no_candidate' };
  }

  const article = pick.row;
  const articleUrl = `${SITE_URL}/article/${article.slug}`;
  console.log(`  Boosting: ${article.title} (/article/${article.slug})`);
  console.log(`  Needs — IG:${pick.needsIg} Threads:${pick.needsTh} Pinterest:${pick.needsPin}`);

  const results = { instagram: 'skipped', threads: 'skipped', pinterest: 'skipped' };
  const photo = article.image_url;
  const fbCaption = article.fb_caption || article.dek || article.title;

  if (pick.needsIg) {
    if (DRY_RUN) {
      results.instagram = 'dry_run';
    } else if (!process.env.INSTAGRAM_USER_ID) {
      results.instagram = 'not_configured';
    } else {
      try {
        await createInstagramPost({
          imageUrl: photo,
          caption: toInstagramCaption(fbCaption, article.category, articleUrl),
        });
        results.instagram = 'posted';
      } catch (err) {
        results.instagram = 'failed';
        console.error(`  [error] Instagram: ${err.message}`);
      }
    }
  }

  if (pick.needsTh) {
    if (DRY_RUN) {
      results.threads = 'dry_run';
    } else if (!process.env.THREADS_USER_ID) {
      results.threads = 'not_configured';
    } else {
      try {
        await createThreadsPost({
          text: toThreadsPost(fbCaption, articleUrl),
          imageUrl: photo,
        });
        results.threads = 'posted';
      } catch (err) {
        results.threads = 'failed';
        console.error(`  [error] Threads: ${err.message}`);
      }
    }
  }

  if (pick.needsPin) {
    if (!DRY_RUN && await wasRecentlyPinned(article.slug, { days: PINTEREST_COOLDOWN_DAYS })) {
      results.pinterest = 'duplicate';
    } else {
      const pinResult = await publishArticlePin({
        slug: article.slug,
        title: article.title,
        dek: article.dek,
        category: article.category,
        fb_caption: fbCaption,
        imageUrl: photo,
        is_evergreen: Boolean(article.is_evergreen),
        kind: article.is_evergreen ? 'guide' : 'news',
      }, { dryRun: DRY_RUN, cooldownDays: PINTEREST_COOLDOWN_DAYS });
      results.pinterest = pinResult.status === 'posted'
        ? 'posted'
        : pinResult.status === 'dry_run'
          ? 'dry_run'
          : pinResult.reason || pinResult.status;
    }
  }

  console.log(`  Results: ${JSON.stringify(results)}`);
  console.log(`  Site: ${articleUrl}`);
  console.log('\n=== Run complete ===');
  return { skipped: false, slug: article.slug, results };
}

if (require.main === module) {
  run().catch((err) => {
    console.error('Fatal error in social-channel-boost:', err);
    process.exit(1);
  });
}

module.exports = { run, pickCandidate, recentlyPostedSlugs };
