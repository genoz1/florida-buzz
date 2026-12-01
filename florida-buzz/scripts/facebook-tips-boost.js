require('dotenv').config();

/**
 * Extra tip posts for the Disney World Tips Daily Page only.
 *
 * Pulls evergreen tip/guide articles and posts them with a community-tips
 * caption + Florida Buzz article URL. Keeps tip volume up without dumping
 * news onto the tips Page.
 *
 * Safety:
 * - No-op unless FB tips Page credentials are enabled
 * - At most one story per run
 * - Skips slugs already successful on facebook_tips in the last COOLDOWN_DAYS
 * - Respects the non-article Facebook feed gate
 *
 *   DRY_RUN=true node scripts/facebook-tips-boost.js
 *   node scripts/facebook-tips-boost.js
 */

const { supabase } = require('../lib/supabase');
const { postToRoutedFacebookPages } = require('../lib/facebook');
const { isNonArticleFacebookAllowed } = require('../lib/facebookDistribution');
const {
  isDisneyWorldTipsEligible,
  looksLikeTipContent,
  tipsPageEnabled,
} = require('../lib/facebookPages');
const { brandSocialImageUrl } = require('../lib/crossPostSocial');

const DRY_RUN = process.env.DRY_RUN === 'true';
const SITE_URL = (process.env.SITE_URL || 'https://thefloridabuzz.com').replace(/\/$/, '');
const LOOKBACK_DAYS = 90;
const COOLDOWN_DAYS = 4;

const TIP_OPENERS = [
  'Park tip:',
  'Save this for your next trip:',
  'Quick Disney tip:',
  'Worth knowing before park day:',
  'Trip tip:',
];

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function articleUrl(slug) {
  return `${SITE_URL}/article/${slug}`;
}

const { compactSocialPreview } = require('../lib/socialPreview');

function tipCaption(article) {
  const opener = pickRandom(TIP_OPENERS);
  const body = compactSocialPreview(String(article.fb_caption || article.title || ''));
  const hook = body || String(article.title || 'Disney tip').trim();
  return `${opener} ${hook}\n\nWould you try this on your next park day?`;
}

async function recentlyPostedTipsSlugs() {
  if (!supabase) return new Set();
  const since = new Date(Date.now() - COOLDOWN_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from('post_log')
    .select('detail')
    .eq('platform', 'facebook_tips')
    .eq('status', 'success')
    .gte('created_at', since)
    .limit(200);
  if (error || !Array.isArray(data)) return new Set();
  const slugs = new Set();
  for (const row of data) {
    const detail = String(row.detail || '');
    const match = detail.match(/\/article\/([a-z0-9-]+)/i)
      || detail.match(/\[link:[^\]]*\/article\/([a-z0-9-]+)/i);
    if (match) slugs.add(match[1].toLowerCase());
  }
  return slugs;
}

async function pickTipCandidate() {
  if (!supabase) return null;
  const since = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from('articles')
    .select('slug, title, dek, category, fb_caption, image_url, published_at, is_evergreen')
    .eq('is_evergreen', true)
    .not('image_url', 'is', null)
    .gte('published_at', since)
    .order('published_at', { ascending: false })
    .limit(60);
  if (error || !Array.isArray(data) || !data.length) return null;

  const recent = await recentlyPostedTipsSlugs();
  const scored = data
    .filter((row) => row.slug && !recent.has(String(row.slug).toLowerCase()))
    .filter((row) => isDisneyWorldTipsEligible({
      ...row,
      kind: 'tips_boost',
      is_evergreen: true,
    }))
    .map((row) => {
      let score = 0;
      if (looksLikeTipContent(row)) score += 5;
      if (/\b(magic kingdom|epcot|hollywood|animal kingdom|lightning lane|rope drop|disney springs)\b/i.test(
        `${row.title} ${row.dek || ''} ${row.category || ''}`
      )) score += 3;
      if (row.image_url) score += 1;
      return { row, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || String(b.row.published_at).localeCompare(String(a.row.published_at)));

  // Prefer tippiest guides, but rotate among the top few so the Page isn't repetitive.
  const top = scored.slice(0, Math.min(8, scored.length));
  if (!top.length) return null;
  return pickRandom(top).row;
}

async function run() {
  console.log(`=== Facebook tips boost (Disney World Tips Daily) — ${new Date().toISOString()} ===`);
  if (DRY_RUN) console.log('DRY RUN: nothing will be posted.\n');

  if (!tipsPageEnabled()) {
    console.log('  [skip] Tips Page not configured/enabled — nothing to boost.');
    console.log('\n=== Run complete ===');
    return { skipped: true, reason: 'tips_page_disabled' };
  }

  const feedGate = isNonArticleFacebookAllowed();
  if (!feedGate.ok) {
    console.log(`  [skip] Tips boost: ${feedGate.reason} — ${feedGate.detail}`);
    console.log('\n=== Run complete ===');
    return { skipped: true, reason: feedGate.reason };
  }

  const article = await pickTipCandidate();
  if (!article) {
    console.log('  [skip] No evergreen tip/guide needs a Tips Page boost right now.');
    console.log('\n=== Run complete ===');
    return { skipped: true, reason: 'no_candidate' };
  }

  const link = articleUrl(article.slug);
  const message = tipCaption(article);
  console.log(`  Boosting tip: ${article.title} (${link})`);
  console.log(`  Caption:\n${message}`);

  const ok = await postToRoutedFacebookPages(
    {
      kind: 'tips_boost',
      pageTarget: 'tips',
      title: article.title,
      slug: article.slug,
      category: article.category,
      is_evergreen: true,
    },
    {
      message,
      link,
      imageUrl: article.image_url || brandSocialImageUrl(SITE_URL),
      dryRun: DRY_RUN,
      linkPlacement: 'caption',
      linkCommentKind: 'guide',
    }
  );

  console.log(ok ? '  Tips Page: posted.' : '  Tips Page: failed or skipped.');
  console.log('\n=== Run complete ===');
  return { skipped: false, slug: article.slug, ok };
}

if (require.main === module) {
  run().catch((err) => {
    console.error('Fatal error in facebook-tips-boost:', err);
    process.exit(1);
  });
}

module.exports = {
  run,
  pickTipCandidate,
  tipCaption,
  recentlyPostedTipsSlugs,
};
