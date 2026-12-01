require('dotenv').config();
const { supabase } = require('../lib/supabase');
const { postToRoutedFacebookPages } = require('../lib/facebook');
const { isNonArticleFacebookAllowed } = require('../lib/facebookDistribution');
const { crossPostToOtherChannels, brandSocialImageUrl } = require('../lib/crossPostSocial');

const DRY_RUN = process.env.DRY_RUN === 'true';
const SITE_URL = process.env.SITE_URL || 'https://thefloridabuzz.com';

// A few variations per type so consecutive posts of the same type don't
// look identical. Picked randomly at post time.

const BRAND_MESSAGES = [
  `🌴 New here? Florida Buzz posts fresh Florida news every day — Disney, Universal, beaches, wildlife, and more. Give us a follow so you don't miss the next one! ${SITE_URL}`,
  `☀️ Florida moves fast — new theme park news, beach finds, and local happenings, every single day. Follow along: ${SITE_URL}`,
  `🐊 From Magic Kingdom updates to hidden beach towns, Florida Buzz covers it daily. Bookmark us: ${SITE_URL}`,
];

const NEWSLETTER_MESSAGES = [
  `📬 Prefer your Florida news in your inbox? Sign up for our free daily roundup — one email, all the best stories: ${SITE_URL}/#newsletter`,
  `✉️ Get the day's best Florida stories delivered straight to you. Free daily email, sign up here: ${SITE_URL}/#newsletter`,
];

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

async function getRandomGuide() {
  if (!supabase) return null;
  const { data, error } = await supabase.from('articles').select('*').eq('is_evergreen', true);
  if (error || !data || !data.length) return null;
  return pickRandom(data);
}

async function buildPost(type) {
  if (type === 'brand') {
    return {
      message: pickRandom(BRAND_MESSAGES),
      link: SITE_URL,
      imageUrl: brandSocialImageUrl(SITE_URL),
      slug: null,
      title: 'Florida Buzz',
      category: 'theme-parks',
    };
  }

  if (type === 'newsletter') {
    return {
      message: pickRandom(NEWSLETTER_MESSAGES),
      link: `${SITE_URL}/#newsletter`,
      imageUrl: brandSocialImageUrl(SITE_URL),
      slug: null,
      title: 'Florida Buzz newsletter',
      category: 'florida-living',
    };
  }

  if (type === 'guide') {
    const guide = await getRandomGuide();
    if (!guide) {
      console.log('  [skip] No guides available yet — falling back to a brand post.');
      return buildPost('brand');
    }
    const guideUrl = `${SITE_URL}/article/${guide.slug}`;
    return {
      message: `📖 Guide: ${guide.title}\n${guide.dek}\nRead the full guide: ${guideUrl}`,
      link: guideUrl,
      imageUrl: guide.image_url || brandSocialImageUrl(SITE_URL),
      slug: guide.slug,
      title: guide.title,
      category: guide.category || 'theme-parks',
      fbCaption: guide.fb_caption || guide.dek || guide.title,
    };
  }

  return null;
}

async function run() {
  console.log(`=== Florida Buzz promo post — ${new Date().toISOString()} ===`);
  if (DRY_RUN) console.log('DRY RUN: nothing will be posted.\n');

  // Rotates through brand / newsletter / guide roughly evenly across runs,
  // without needing any stored state — derived purely from the current time.
  const ROTATION = ['brand', 'newsletter', 'guide'];
  const slot = Math.floor(Date.now() / (12 * 60 * 60 * 1000)) % ROTATION.length;
  const type = ROTATION[slot];

  console.log(`Post type this run: ${type}`);

  const post = await buildPost(type);
  if (!post) {
    console.error('  [error] Could not build a post for this rotation slot.');
    return;
  }

  const feedGate = isNonArticleFacebookAllowed();
  if (!feedGate.ok) {
    console.log(`  [skip] Facebook promo: ${feedGate.reason} — ${feedGate.detail}`);
  } else {
    // Guide promos → Disney World Tips Daily only when WDW-eligible;
    // non-Disney guides + brand/newsletter stay on Florida Buzz.
    const ok = await postToRoutedFacebookPages(
      {
        kind: type === 'guide' ? 'guide' : 'promo',
        title: post.title,
        category: post.category,
        slug: post.slug,
        dek: post.fbCaption || post.message,
        is_evergreen: type === 'guide',
      },
      {
        message: post.message,
        link: post.link,
        imageUrl: post.imageUrl,
        dryRun: DRY_RUN,
        linkPlacement: 'caption',
        linkCommentKind: type === 'guide' ? 'guide' : 'article',
      }
    );
    console.log(ok ? '  Facebook: posted.' : '  Facebook: failed or skipped.');
  }

  // Instagram / Threads / Pinterest — same promo copy, always attempted so
  // non-Facebook channels keep pace even when the FB feed gate skips.
  await crossPostToOtherChannels({
    slug: post.slug,
    title: post.title,
    category: post.category,
    fbCaption: post.fbCaption || post.message,
    imageUrl: post.imageUrl,
    instagramCaption: post.message,
    threadsText: post.message,
    dryRun: DRY_RUN,
    // Brand/newsletter skip Pinterest via eligibility; guide type can pin.
    kind: type === 'guide' ? 'guide' : type,
    is_evergreen: type === 'guide',
    platforms: type === 'guide'
      ? ['instagram', 'threads', 'pinterest']
      : ['instagram', 'threads'],
  });

  console.log('\n=== Run complete ===');
}

if (require.main === module) {
  run().catch((err) => {
    console.error('Fatal error in promo-post run:', err);
    process.exit(1);
  });
}

module.exports = { run, buildPost };
