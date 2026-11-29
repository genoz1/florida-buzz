require('dotenv').config();

/**
 * Extra Instagram / Threads / Pinterest posts from recent photo articles.
 * Keeps non-Facebook channels busier without touching the Facebook feed drain.
 *
 * Safety:
 * - At most one story per run
 * - Skips stories already logged as successful on that platform in the last 5 days
 * - Requires a real image_url
 *
 *   DRY_RUN=true node scripts/social-channel-boost.js
 *   node scripts/social-channel-boost.js
 */

const { supabase } = require('../lib/supabase');
const { crossPostToOtherChannels } = require('../lib/crossPostSocial');

const DRY_RUN = process.env.DRY_RUN === 'true';
const SITE_URL = (process.env.SITE_URL || 'https://thefloridabuzz.com').replace(/\/$/, '');
const LOOKBACK_DAYS = 14;
const COOLDOWN_DAYS = 5;

async function recentlyPostedSlugs(platform) {
  if (!supabase) return new Set();
  const since = new Date(Date.now() - COOLDOWN_DAYS * 24 * 60 * 60 * 1000).toISOString();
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
    recentlyPostedSlugs('pinterest'),
  ]);

  // Prefer stories missing from at least two non-FB channels.
  const scored = data
    .filter((row) => row.image_url && row.slug)
    .map((row) => {
      const slug = String(row.slug).toLowerCase();
      let missing = 0;
      if (!igRecent.has(slug)) missing += 1;
      if (!thRecent.has(slug)) missing += 1;
      if (!pinRecent.has(slug)) missing += 1;
      return { row, missing, slug };
    })
    .filter((entry) => entry.missing >= 2)
    .sort((a, b) => b.missing - a.missing || String(b.row.published_at).localeCompare(String(a.row.published_at)));

  return scored[0]?.row || null;
}

async function run() {
  console.log(`=== Social channel boost (IG/Threads/Pinterest) — ${new Date().toISOString()} ===`);
  if (DRY_RUN) console.log('DRY RUN: nothing will be posted.\n');

  const article = await pickCandidate();
  if (!article) {
    console.log('  [skip] No recent photo article needs a non-Facebook boost.');
    console.log('\n=== Run complete ===');
    return { skipped: true, reason: 'no_candidate' };
  }

  console.log(`  Boosting: ${article.title} (/article/${article.slug})`);
  const results = await crossPostToOtherChannels({
    slug: article.slug,
    title: article.title,
    category: article.category,
    fbCaption: article.fb_caption || article.dek || article.title,
    imageUrl: article.image_url,
    dryRun: DRY_RUN,
  });

  console.log(`  Results: ${JSON.stringify(results)}`);
  console.log(`  Site: ${SITE_URL}/article/${article.slug}`);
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
