const express = require('express');
const router = express.Router();
const { supabase, storeGeneratedImage, thumbUrl } = require('../lib/supabase');
const { spawn } = require('child_process');
const path = require('path');
const multer = require('multer');
const reviewPhotoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
const { logNotFound } = require('../lib/notFoundLog');
const { createPin } = require('../lib/pinterest');
const { ARTICLE_PLACEHOLDER_PATH, isUsableArticleImage } = require('../lib/articleImages');
const {
  pickFeaturedThemeParkStories,
  pickMoreThemeParkStories,
  pickAroundFlorida,
  pickExploreFloridaTiles,
} = require('../lib/homePage');
const { homePlaceTag } = require('../lib/homePlaceTag');
const { prepareArticleForDisplay, selectArticlePlanningOffers, additionalSourcesForArticle } = require('../lib/articlePresentation');
const { SOCIAL_PROFILES } = require('../lib/socialProfiles');
const { loadArticleDiscussion } = require('../lib/articleDiscussion');
const { renderBuzzSocialImage } = require('../lib/buzzSocialImage');
const { processFacebookWebhook, verifyFacebookSignature } = require('../lib/facebookBuzz');
const {
  undercoverTouristUrl,
  getActiveOffers,
  articleShowsPlanningOffers,
  hotelsComUrl,
  hotelsComConfigured,
} = require('../lib/affiliates');
const { normalizeHotelsDest } = require('../lib/affiliates/hotelsCom');
const { afterSubscribeWelcome } = require('../lib/email/welcomeSeries');
const {
  UpstreamError,
  isUpstreamError,
  isPlaceholderSlug,
  createArticlesQuery,
} = require('../lib/articlesQuery');
const { createSitemapBuilder } = require('../lib/sitemapBuilder');
const {
  logRequestOutcome,
  recordArticle404,
  recordArticle503,
  recordSitemapUrlCount,
} = require('../lib/requestObservability');

const ARCHIVE_PAGE_SIZE = 24;

const articlesQuery = createArticlesQuery({ client: supabase, env: process.env });

// Logs the 404 and renders the page — a drop-in replacement for the old
// `res.status(404).render('404')`, used everywhere a route matches but the
// specific requested item (article slug, category, etc.) doesn't exist.
function render404(req, res, { routeType = 'page', slug = null } = {}) {
  if (routeType === 'article') recordArticle404();
  logRequestOutcome({ status: 404, routeType, slug });
  logNotFound(req.originalUrl, req.get('referer'));
  return res.status(404).render('404', {
    robots: 'noindex,follow',
    omitCanonical: true,
  });
}

function absoluteArticleUrl(slug) {
  const siteUrl = (process.env.SITE_URL || 'https://thefloridabuzz.com').replace(/\/$/, '');
  return `${siteUrl}/article/${slug}`;
}

function render503(req, res, { routeType = 'page', slug = null, error = null } = {}) {
  if (routeType === 'article') recordArticle503();
  logRequestOutcome({
    status: 503,
    routeType,
    slug,
    errorCategory: error?.category || 'supabase_query',
    message: error?.message || null,
  });
  res.set('Retry-After', '300');
  res.set('Cache-Control', 'no-store');
  return res.status(503).render('unavailable', {
    canonicalPath: req.path || '',
  });
}

const CATEGORY_LABELS = {
  'theme-parks': '🏰 Theme Parks',
  space: '🚀 Space',
  beaches: '🏖 Beaches',
  'florida-living': '🌴 Florida Living',
  wildlife: '🦩 Wildlife',
  cruises: '🚢 Cruises',
  food: '🍔 Food',
  events: '🎉 Events',
  'travel-deals': '🏷️ Travel Deals',
};
const CATEGORY_ORDER = Object.keys(CATEGORY_LABELS);

const buzzSocialImageCache = new Map();

router.get('/integrations/meta/facebook/webhook', (req, res) => {
  const expected = process.env.META_WEBHOOK_VERIFY_TOKEN;
  if (!expected || req.query['hub.mode'] !== 'subscribe' || req.query['hub.verify_token'] !== expected) {
    return res.sendStatus(403);
  }
  return res.status(200).type('text/plain').send(String(req.query['hub.challenge'] || ''));
});

router.post('/integrations/meta/facebook/webhook', express.raw({ type: 'application/json', limit: '100kb' }), (req, res) => {
  const secret = process.env.META_APP_SECRET;
  const signature = req.get('X-Hub-Signature-256') || '';
  if (!supabase || !verifyFacebookSignature(req.body, signature, secret)) return res.sendStatus(403);
  let payload;
  try {
    payload = JSON.parse(req.body.toString('utf8'));
  } catch {
    return res.sendStatus(400);
  }
  res.sendStatus(200);
  setImmediate(() => {
    processFacebookWebhook(supabase, payload)
      .catch((error) => console.error(`Facebook Buzz webhook processing failed: ${error.message}`));
  });
});

const { socialProfileDestination, forwardSocialTracking } = require('../lib/socialTracking');

router.get('/go/social/:account', (req, res) => {
  const destination = socialProfileDestination(String(req.params.account));
  if (!destination) return render404(req, res);
  res.set('Cache-Control', 'no-store');
  return res.redirect(302, destination);
});

router.get('/go/buzz/:slug', (req, res) => {
  const slug = String(req.params.slug || '').toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return render404(req, res);
  const destination = new URL(`/buzz/${slug}`, process.env.SITE_URL || 'https://thefloridabuzz.com');
  destination.searchParams.set('utm_source', 'facebook');
  destination.searchParams.set('utm_medium', 'organic_social');
  destination.searchParams.set('utm_campaign', 'buzz_board_launch');
  destination.searchParams.set('utm_content', slug);
  forwardSocialTracking(destination, req.query);
  res.set('Cache-Control', 'no-store');
  return res.redirect(302, `${destination.pathname}${destination.search}`);
});

router.get('/go/ig/:slug', (req, res) => {
  const slug = String(req.params.slug || '').toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return render404(req, res);
  const destination = new URL(`/buzz/${slug}`, process.env.SITE_URL || 'https://thefloridabuzz.com');
  destination.searchParams.set('utm_source', 'instagram');
  destination.searchParams.set('utm_medium', 'organic_social');
  destination.searchParams.set('utm_campaign', 'buzz_board_launch');
  destination.searchParams.set('utm_content', slug);
  forwardSocialTracking(destination, req.query);
  res.set('Cache-Control', 'no-store');
  return res.redirect(302, `${destination.pathname}${destination.search}`);
});

function redirectHotelsAffiliate(req, res, destKey) {
  const url = hotelsComUrl(process.env, destKey);
  if (!url) return render404(req, res);
  res.set('Cache-Control', 'no-store');
  return res.redirect(302, url);
}

router.get('/go/hotels', (req, res) => redirectHotelsAffiliate(req, res, null));

router.get('/go/hotels/:dest', (req, res) => {
  const dest = normalizeHotelsDest(req.params.dest);
  if (!dest) return render404(req, res);
  return redirectHotelsAffiliate(req, res, dest);
});

// Short branded Undercover Tourist link for podcast descriptions / show notes.
// Podcast apps often break long CJ query URLs; this 302s to the tracked affiliate URL.
router.get('/go/undercover', (req, res) => {
  const url = undercoverTouristUrl(process.env);
  res.set('Cache-Control', 'no-store');
  return res.redirect(302, url);
});
router.get('/go/uct', (req, res) => {
  const url = undercoverTouristUrl(process.env);
  res.set('Cache-Control', 'no-store');
  return res.redirect(302, url);
});

router.get('/images/buzz-board-social/:slug.png', async (req, res) => {
  if (!supabase) return render404(req, res);
  const slug = String(req.params.slug || '').toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return render404(req, res);

  try {
    let buffer = buzzSocialImageCache.get(slug);
    if (!buffer) {
      const { data: discussion, error } = await supabase.from('discussions')
        .select('question, category')
        .eq('slug', slug)
        .eq('status', 'published')
        .eq('moderation_status', 'published')
        .maybeSingle();
      if (error || !discussion) return render404(req, res);
      buffer = await renderBuzzSocialImage(discussion);
      if (buzzSocialImageCache.size >= 100) buzzSocialImageCache.delete(buzzSocialImageCache.keys().next().value);
      buzzSocialImageCache.set(slug, buffer);
    }
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    return res.send(buffer);
  } catch (error) {
    console.error(`Could not render Buzz Board social image for ${slug}: ${error.message}`);
    return res.status(500).send('Could not render social image.');
  }
});

const CITY_LABELS = {
  jacksonville: 'Jacksonville Area',
  tampa: 'Tampa Bay',
  orlando: 'Orlando',
  miami: 'Miami',
};
const CITY_ORDER = Object.keys(CITY_LABELS);

const CITY_SEO = {
  jacksonville: {
    title: 'Jacksonville Area Events & Things to Do',
    description: 'Festivals, concerts, and local events in Jacksonville, Jacksonville Beach, Ponte Vedra, Amelia Island, and St. Augustine.',
    intro: 'Festivals, concerts, and local events across Northeast Florida — Jacksonville, Jacksonville Beach, Ponte Vedra, Amelia Island, and St. Augustine.',
  },
  tampa: {
    title: 'Tampa Bay Events & Things to Do',
    description: 'Festivals, concerts, and local events in Tampa and St. Petersburg.',
    intro: 'Festivals, concerts, and local events across the Tampa Bay area — Tampa and St. Petersburg.',
  },
  orlando: {
    title: 'Orlando Events & Things to Do',
    description: 'Local festivals, concerts, sports, and community events in and around Orlando, beyond the theme parks.',
    intro: 'Local festivals, concerts, sports, and community events in and around Orlando — separate from our theme park coverage.',
  },
  miami: {
    title: 'Miami Events & Things to Do',
    description: 'Festivals, concerts, and local events in and around Miami.',
    intro: 'Festivals, concerts, and local events in and around Miami.',
  },
};

const CATEGORY_SEO = {
  'theme-parks': {
    title: 'Disney World & Universal Orlando News',
    description: 'Daily news, ride updates, price changes, and planning tips for Walt Disney World, Universal Orlando, and Central Florida\u2019s theme parks.',
    intro: 'The latest on Walt Disney World, Universal Orlando, and Central Florida\u2019s theme parks — ride closures, price changes, new attractions, and planning tips.',
  },
  space: {
    title: 'Florida Space Launches & NASA News',
    description: 'Launch schedules, NASA updates, and Space Coast news from Cape Canaveral and Kennedy Space Center.',
    intro: 'Live launch schedules, NASA updates, and Space Coast news from Cape Canaveral and Kennedy Space Center.',
  },
  beaches: {
    title: 'Florida Beaches Guide & News',
    description: 'Beach conditions, top spots, and coastal news from the Gulf Coast to the Atlantic side of Florida.',
    intro: 'Beach conditions, top spots, and coastal news from the Gulf Coast to the Atlantic side of Florida.',
  },
  'florida-living': {
    title: 'Florida Living News & Lifestyle',
    description: 'Weather, local culture, and everyday Florida living — news for residents and transplants alike.',
    intro: 'Weather, local culture, and everyday Florida living — news for residents and transplants alike.',
  },
  wildlife: {
    title: 'Florida Wildlife News',
    description: 'Manatee sightings, gator news, conservation updates, and wildlife encounters from across Florida.',
    intro: 'Manatee sightings, gator news, conservation updates, and wildlife encounters from across Florida.',
  },
  cruises: {
    title: 'Florida Cruise News',
    description: 'Port Canaveral and Florida cruise line news, new itineraries, and sailing updates.',
    intro: 'Port Canaveral and Florida cruise line news, new itineraries, and sailing updates.',
  },
  food: {
    title: 'Florida Food & Restaurant News',
    description: 'New restaurants, food festivals, and dining news from across Florida.',
    intro: 'New restaurants, food festivals, and dining news from across Florida.',
  },
  events: {
    title: 'Florida Events & Festivals',
    description: 'Festivals, fireworks, holiday events, and things to do across Florida.',
    intro: 'Festivals, fireworks, holiday events, and things to do across Florida.',
  },
  'travel-deals': {
    title: 'Florida Travel Deals',
    description: 'Ticket discounts, hotel deals, and money-saving finds for Disney, Universal, and Florida travel.',
    intro: 'Ticket discounts, hotel deals, and money-saving finds for Disney, Universal, and Florida travel.',
  },
};

// Pillar pages: hand-curated "hub" pages that round up every guide on a
// specific subject in one place, with internal links to each. Good for SEO
// Linked from the public guides archive. Adding a new pillar is just a new entry here — no new routes,
// templates, or DB fields needed. `keywords` are matched case-insensitively
// against each guide's title/dek within `category` to decide what belongs.
const PILLARS = {
  'disney-world-planning': {
    title: 'The Complete Walt Disney World Planning Guide',
    description:
      "Every Walt Disney World guide we've published, in one place — tickets and park hopping, hotels, dining, and the money-saving strategies worth knowing before you book.",
    category: 'theme-parks',
    keywords: ['disney', 'magic kingdom', 'epcot', 'hollywood studios', 'animal kingdom', 'walt disney world'],
  },
};

function placeholderImg(category) {
  return ARTICLE_PLACEHOLDER_PATH;
}

// Rewrites a Supabase Storage URL to request a resized/compressed version via
// Supabase's built-in image transformation endpoint, instead of serving the
// full-size original (AI-generated images are 1536x1024; real downloaded
// photos can be several MB) on every single page view. This is what was
// driving Supabase bandwidth usage well over the free tier's monthly limit.
// Non-Supabase URLs (including the local designed placeholder) pass through
// untouched — they're already small and hosted elsewhere.
function resizeImg(url, width) {
  if (!url || typeof url !== 'string') return url;
  if (!url.includes('/storage/v1/object/public/')) return url;
  const rendered = url.replace('/storage/v1/object/public/', '/storage/v1/render/image/public/');
  const sep = rendered.includes('?') ? '&' : '?';
  return `${rendered}${sep}width=${width}&quality=75`;
}

function timeAgo(dateStr) {
  const diffMs = Date.now() - new Date(dateStr).getTime();
  const hrs = Math.floor(diffMs / 3600000);
  if (hrs < 1) return 'just now';
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

/** Calendar date for story cards (America/New_York). Empty when unavailable. */
function formatPubDate(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'America/New_York',
  });
}

/**
 * Public article loader. Distinguishes:
 * - successful empty result → []
 * - upstream/query failure after retries → throws UpstreamError (never [])
 * Sample/demo rows are never returned on production-like hosts.
 */
async function getArticles(opts = {}) {
  const result = await articlesQuery.queryArticles(opts);
  return result.articles;
}

async function hasAnyRealArticles() {
  const result = await articlesQuery.hasAnyRealArticles();
  if (!result.ok) throw result.error;
  return result.hasArticles;
}

router.get('/', async (req, res) => {
  let themeParkNews;
  let guides;
  let featuredLead = null;
  let featuredSide = [];
  let moreThemeParks = [];
  let aroundFlorida = {};
  try {
    // Theme-park news drives the photo-led feature band. Evergreen guides stay
    // in their own section. Never put a "Story image coming soon" placeholder
    // in homepage feature slots — only stories with usable images qualify.
    themeParkNews = await getArticles({
      category: 'theme-parks',
      excludeEvergreen: true,
      limit: 24,
    });
    const featured = pickFeaturedThemeParkStories(themeParkNews);
    featuredLead = featured.lead;
    featuredSide = featured.side;
    moreThemeParks = pickMoreThemeParkStories(themeParkNews, featured.usedSlugs, 3);

    guides = (await getArticles({ evergreenOnly: true, author: 'Gene Zentko', limit: 6 })).slice(0, 3);

    const aroundRaw = {};
    await Promise.all(
      CATEGORY_ORDER.filter((cat) => cat !== 'theme-parks').map(async (cat) => {
        const categoryArticles = await getArticles({ category: cat, excludeEvergreen: true, limit: 6 });
        aroundRaw[cat] = categoryArticles;
      })
    );
    aroundFlorida = pickAroundFlorida(aroundRaw, CATEGORY_ORDER, featured.usedSlugs, 3);
  } catch (err) {
    if (isUpstreamError(err)) return render503(req, res, { routeType: 'home', error: err });
    throw err;
  }

  let podcastShow = null;
  let podcastLatest = null;
  let podcastRecent = [];
  let podcastPlatformLinks = [];
  try {
    const podcasts = require('../lib/podcasts');
    if (podcasts.config(process.env).enabled !== false) {
      const { store } = podcasts.production(process.env);
      podcastShow = await store.getShow(podcasts.config(process.env).defaultShowSlug || 'florida-buzz-disney');
      if (podcastShow) {
        const published = await store.listPublishedEpisodes(podcastShow.id);
        podcastLatest = published[0] || null;
        podcastRecent = published.slice(0, 3);
        if (typeof store.listPlatformLinks === 'function') {
          podcastPlatformLinks = await store.listPlatformLinks(podcastShow.id);
        }
      }
    }
  } catch (err) {
    console.error('[home] podcast section skipped:', err.message);
  }

  const tools = [
    {
      href: '/wait-times',
      kicker: 'Live',
      title: 'Wait Times',
      blurb: 'Park waits, updated often.',
    },
    {
      href: '/planner',
      kicker: 'Plan',
      title: 'Day Planner',
      blurb: 'Build a printable park day.',
    },
    {
      href: '/dining',
      kicker: 'Eat',
      title: 'Dining',
      blurb: 'Disney & Universal restaurants.',
    },
    {
      href: '/buzz',
      kicker: 'Talk',
      title: 'Buzz Board',
      blurb: 'Tips from fellow readers.',
    },
  ];

  const exploreTiles = pickExploreFloridaTiles(aroundFlorida);

  res.render('home', {
    featuredLead,
    featuredSide,
    moreThemeParks,
    aroundFlorida,
    exploreTiles,
    guides,
    tools,
    undercoverTouristUrl: undercoverTouristUrl(),
    planningOffers: getActiveOffers(process.env, {
      placement: 'home',
      limit: hotelsComConfigured(process.env) ? 2 : 1,
    }),
    podcastShow,
    podcastLatest,
    podcastRecent,
    podcastPlatformLinks,
    // Sitewide chrome no longer shows a scrolling ticker.
    ticker: [],
    categoryLabels: CATEGORY_LABELS,
    placeholderImg,
    thumbUrl,
    resizeImg,
    timeAgo,
    formatPubDate,
    homePlaceTag,
    socialProfiles: SOCIAL_PROFILES,
  });
});

async function renderArchivePage(req, res, {
  kind,
  key,
  labels,
  seoMap,
  filter,
  extra = {},
}) {
  if (!labels[key]) return render404(req, res, { routeType: kind });

  const pageRaw = Number(req.params.page || req.query.page || 1);
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;
  if (req.params.page && page < 2) {
    return res.redirect(301, kind === 'category' ? `/category/${key}` : `/city/${key}`);
  }

  let all;
  try {
    all = await getArticles(filter);
  } catch (err) {
    if (isUpstreamError(err)) return render503(req, res, { routeType: kind, error: err });
    throw err;
  }

  const totalPages = Math.max(1, Math.ceil(all.length / ARCHIVE_PAGE_SIZE));
  if (page > totalPages && all.length) {
    return render404(req, res, { routeType: kind });
  }
  const start = (page - 1) * ARCHIVE_PAGE_SIZE;
  const articles = all.slice(start, start + ARCHIVE_PAGE_SIZE);
  const seo = seoMap[key] || {};
  const basePath = kind === 'category' ? `/category/${key}` : `/city/${key}`;
  const canonicalPath = page > 1 ? `${basePath}/page/${page}` : basePath;

  const view = kind === 'category' ? 'category' : 'city';
  return res.render(view, {
    [kind === 'category' ? 'category' : 'city']: key,
    articles,
    ticker: [],
    categoryLabels: CATEGORY_LABELS,
    cityLabels: kind === 'category' && key === 'events' ? CITY_LABELS : kind === 'city' ? CITY_LABELS : null,
    seoTitle: seo.title,
    seoDescription: seo.description,
    seoIntro: seo.intro,
    placeholderImg,
    thumbUrl,
    resizeImg,
    timeAgo,
    pagination: {
      page,
      totalPages,
      total: all.length,
      basePath,
      prevHref: page <= 1 ? null : page === 2 ? basePath : `${basePath}/page/${page - 1}`,
      nextHref: page >= totalPages ? null : `${basePath}/page/${page + 1}`,
    },
    canonicalPath,
    ...extra,
  });
}

router.get('/search', async (req, res) => {
  const rawQ = typeof req.query.q === 'string' ? req.query.q : '';
  const pageRaw = Number(req.query.page || 1);
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;

  let result;
  try {
    result = await articlesQuery.searchArticles({ q: rawQ, limit: 200 });
  } catch (err) {
    if (isUpstreamError(err)) return render503(req, res, { routeType: 'search', error: err });
    throw err;
  }

  const all = result.articles || [];
  const totalPages = Math.max(1, Math.ceil(all.length / ARCHIVE_PAGE_SIZE) || 1);
  if (result.query && page > totalPages && all.length) {
    return render404(req, res, { routeType: 'search' });
  }
  if (!result.query && page > 1) {
    return res.redirect(301, '/search');
  }
  if (result.query && page < 1) {
    return res.redirect(302, `/search?q=${encodeURIComponent(result.query)}`);
  }

  const start = (page - 1) * ARCHIVE_PAGE_SIZE;
  const articles = all.slice(start, start + ARCHIVE_PAGE_SIZE);
  const qs = result.query ? `q=${encodeURIComponent(result.query)}` : '';
  const pageHref = (p) => {
    if (!qs) return '/search';
    return p <= 1 ? `/search?${qs}` : `/search?${qs}&page=${p}`;
  };

  return res.render('search', {
    category: null,
    query: result.query,
    articles,
    ticker: [],
    categoryLabels: CATEGORY_LABELS,
    placeholderImg,
    thumbUrl,
    resizeImg,
    timeAgo,
    pagination: result.query
      ? {
          page,
          totalPages: all.length ? totalPages : 1,
          total: all.length,
          prevHref: page <= 1 ? null : pageHref(page - 1),
          nextHref: page >= totalPages || !all.length ? null : pageHref(page + 1),
        }
      : null,
    canonicalPath: '/search',
  });
});

router.get('/category/:cat', async (req, res) => {
  return renderArchivePage(req, res, {
    kind: 'category',
    key: req.params.cat,
    labels: CATEGORY_LABELS,
    seoMap: CATEGORY_SEO,
    filter: { category: req.params.cat },
  });
});

router.get('/category/:cat/page/:page', async (req, res) => {
  return renderArchivePage(req, res, {
    kind: 'category',
    key: req.params.cat,
    labels: CATEGORY_LABELS,
    seoMap: CATEGORY_SEO,
    filter: { category: req.params.cat },
  });
});

router.get('/city/:city', async (req, res) => {
  return renderArchivePage(req, res, {
    kind: 'city',
    key: req.params.city,
    labels: CITY_LABELS,
    seoMap: CITY_SEO,
    filter: { city: req.params.city },
  });
});

router.get('/city/:city/page/:page', async (req, res) => {
  return renderArchivePage(req, res, {
    kind: 'city',
    key: req.params.city,
    labels: CITY_LABELS,
    seoMap: CITY_SEO,
    filter: { city: req.params.city },
  });
});

router.get('/article/:slug', async (req, res) => {
  const { slug } = req.params;
  const { resolveArticleRedirect } = require('../lib/articleRedirects');
  const { numberedSuffix } = require('../lib/duplicateSlugs');
  const redirectTo = resolveArticleRedirect(slug);
  if (redirectTo) {
    return res.redirect(301, absoluteArticleUrl(redirectTo));
  }

  // Collapse serial -2/-3 collision URLs onto the bare slug when it still exists.
  const numbered = numberedSuffix(slug);
  if (numbered) {
    try {
      const bareRows = await getArticles({ slug: numbered.base, limit: 1 });
      if (bareRows[0]) {
        return res.redirect(301, absoluteArticleUrl(numbered.base));
      }
    } catch (err) {
      if (isUpstreamError(err)) {
        return render503(req, res, { routeType: 'article', slug, error: err });
      }
      throw err;
    }
  }

  let article;
  let related = [];
  try {
    // Exact slug lookup — successful empty result is a genuine 404;
    // upstream failures throw UpstreamError and become 503.
    const rows = await getArticles({ slug, limit: 1 });
    article = rows[0];
    if (!article) {
      return render404(req, res, { routeType: 'article', slug });
    }

    const categoryArticles = await getArticles({
      category: article.category,
      ...(article.is_evergreen ? { evergreenOnly: true } : {}),
      limit: 24,
    });
    const pool = categoryArticles.filter((a) => a.slug !== slug);
    // Spread related links across the category instead of always the newest 3,
    // so older indexable URLs keep receiving internal PageRank.
    related = [];
    if (pool.length) {
      related.push(pool[0]);
      if (pool.length > 2) related.push(pool[Math.floor(pool.length / 2)]);
      if (pool.length > 1) related.push(pool[pool.length - 1]);
      related = [...new Map(related.map((a) => [a.slug, a])).values()].slice(0, 3);
    }
  } catch (err) {
    if (isUpstreamError(err)) {
      return render503(req, res, { routeType: 'article', slug, error: err });
    }
    throw err;
  }

  const buzzDiscussion = await loadArticleDiscussion(
    supabase,
    article,
    process.env.BUZZ_BOARD_ENABLED === 'true'
  );

  // High-intent categories only (parks, cruises, travel deals).
  // Avoid pitching lodging/tickets on beaches/wildlife/etc. evergreen pages.
  const showPlanningOffers = articleShowsPlanningOffers(article.category);
  const hotelDest = /port canaveral|cruise/i.test(`${article.title} ${article.dek || ''}`)
    ? 'port-canaveral'
    : /universal/i.test(`${article.title} ${article.dek || ''}`)
      ? 'universal'
      : /disney/i.test(`${article.title} ${article.dek || ''}`)
        ? 'disney'
        : null;

  const noindexPlaceholder = isPlaceholderSlug(article.slug)
    || /insufficient source material/i.test(article.title || '');

  res.render('article', {
    article: prepareArticleForDisplay(article),
    additionalSources: additionalSourcesForArticle(article.slug),
    buzzDiscussion,
    related,
    ticker: [],
    planningOffers: showPlanningOffers
      ? selectArticlePlanningOffers(article, getActiveOffers(process.env, {
        placement: 'article',
        limit: hotelsComConfigured(process.env) ? 3 : 2,
        dest: hotelDest,
      }))
      : [],
    categoryLabels: CATEGORY_LABELS,
    placeholderImg,
    thumbUrl,
    resizeImg,
    timeAgo,
    robots: noindexPlaceholder ? 'noindex,follow' : undefined,
  });
});

const { createGuidesArchiveHandler } = require('../lib/guidesArchive');
const renderGuidesArchive = createGuidesArchiveHandler({
  getArticles, render404, render503, isUpstreamError,
  viewLocals: { categoryLabels: CATEGORY_LABELS, placeholderImg, thumbUrl, resizeImg, timeAgo,
    guideHubs: Object.entries(PILLARS).map(([slug, pillar]) => ({ href: '/guide/' + slug, ...pillar })) },
});
router.get('/guides', renderGuidesArchive);
router.get('/guides/page/:page', renderGuidesArchive);

router.get('/guide/:pillarSlug', async (req, res) => {
  const { pillarSlug } = req.params;
  const pillar = PILLARS[pillarSlug];
  if (!pillar) return render404(req, res);

  let categoryGuides;
  try {
    categoryGuides = await getArticles({ category: pillar.category, evergreenOnly: true });
  } catch (err) {
    if (isUpstreamError(err)) return render503(req, res, { routeType: 'pillar', error: err });
    throw err;
  }
  const keywordRegex = new RegExp(pillar.keywords.join('|'), 'i');
  const guides = categoryGuides.filter((g) => keywordRegex.test(g.title) || keywordRegex.test(g.dek));

  res.render('pillar', {
    pillar,
    pillarSlug,
    guides,
    ticker: [],
    categoryLabels: CATEGORY_LABELS,
    placeholderImg,
    thumbUrl,
    resizeImg,
    timeAgo,
  });
});

router.get('/privacy', (req, res) => {
  res.render('privacy');
});

router.get('/about', (req, res) => {
  res.render('about');
});

router.get('/merch', async (req, res, next) => {
  try {
    const { merchConfigAsync } = require('../lib/merch');
    const merch = await merchConfigAsync(process.env);
    res.render('merch', {
      merch,
      pageTitle: 'Buzz Merch — The Florida Buzz',
    });
  } catch (err) {
    next(err);
  }
});

router.get('/sponsors', (req, res) => {
  const { sponsorsConfig } = require('../lib/sponsors');
  res.render('sponsors', {
    sponsors: sponsorsConfig(),
    pageTitle: 'Sponsors — The Florida Buzz',
    pageDescription:
      'Meet the partners who support Florida Buzz — starting with Rook Careers — and learn how to sponsor our site and podcasts.',
  });
});

const sponsorLogoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter(req, file, cb) {
    const ok = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.mimetype);
    cb(ok ? null : new Error('Logo must be PNG, JPG, WebP, or SVG.'), ok);
  },
});

router.get('/sponsors/become', (req, res) => {
  const { becomeSponsorPageData } = require('../lib/sponsors');
  const page = becomeSponsorPageData(process.env);
  const flash = {
    errors: [],
    canceled: req.query.canceled === '1',
    stripePending: req.query.received === '1',
    companyName: typeof req.query.company === 'string' ? req.query.company : '',
  };
  res.render('become-sponsor', {
    ...page,
    formValues: {},
    flash,
    pageTitle: 'Become a Sponsor — The Florida Buzz',
    pageDescription:
      'View the Florida Buzz sponsor packet, compare Supporting, Featured, and Premier annual packages, and apply with your logo and listing description.',
  });
});

router.get('/sponsors/packet', (req, res) => {
  const { SPONSOR_PACKET } = require('../lib/sponsors');
  // Prefer the official PDF packet; keep ?format=html for the lightweight web view.
  if (String(req.query.format || '').toLowerCase() === 'html') {
    const { becomeSponsorPageData } = require('../lib/sponsors');
    const page = becomeSponsorPageData(process.env);
    return res.render('sponsor-packet', {
      packet: page.packet,
      tiers: page.tiers,
    });
  }
  return res.redirect(302, SPONSOR_PACKET.pdfPath);
});

router.get('/sponsors/become/success', (req, res) => {
  res.render('become-sponsor-success', {
    paid: Boolean(req.query.session_id),
    companyName: typeof req.query.company === 'string' ? req.query.company : '',
  });
});

router.post('/sponsors/become', (req, res) => {
  sponsorLogoUpload.single('logo')(req, res, async (uploadErr) => {
    const { becomeSponsorPageData } = require('../lib/sponsors');
    const { submitApplication } = require('../lib/sponsorApplications');
    const page = becomeSponsorPageData(process.env);

    const renderForm = (errors, values, extraFlash = {}) => {
      res.status(errors.length ? 400 : 200).render('become-sponsor', {
        ...page,
        formValues: values || {},
        flash: { errors, canceled: false, stripePending: false, companyName: '', ...extraFlash },
        pageTitle: 'Become a Sponsor — The Florida Buzz',
      });
    };

    if (uploadErr) {
      return renderForm([uploadErr.message || 'Logo upload failed.'], {
        companyName: req.body?.company_name,
        contactName: req.body?.contact_name,
        email: req.body?.email,
        phone: req.body?.phone,
        website: req.body?.website_url,
        description: req.body?.description,
        tierId: req.body?.tier_id,
      });
    }

    try {
      const siteUrl = `${req.protocol}://${req.get('host')}`;
      const result = await submitApplication({
        body: req.body || {},
        file: req.file,
        env: process.env,
        siteUrl,
      });

      if (result.spam) {
        return res.redirect('/sponsors/become/success');
      }
      if (!result.ok) {
        return renderForm(result.errors, result.values);
      }
      if (result.checkoutUrl) {
        return res.redirect(303, result.checkoutUrl);
      }
      return res.redirect(
        303,
        `/sponsors/become?received=1&company=${encodeURIComponent(result.record.companyName)}#apply`
      );
    } catch (err) {
      console.error('[sponsors] application failed:', err);
      return renderForm(['Something went wrong saving your application. Please try again.'], {
        companyName: req.body?.company_name,
        contactName: req.body?.contact_name,
        email: req.body?.email,
        phone: req.body?.phone,
        website: req.body?.website_url,
        description: req.body?.description,
        tierId: req.body?.tier_id,
      });
    }
  });
});

router.get('/editorial-standards', (req, res) => {
  res.render('editorial-standards');
});

router.get('/corrections-policy', (req, res) => {
  res.render('corrections');
});

router.get('/gene-zentko', async (req, res) => {
  const recentArticles = await getArticles({ author: 'Gene Zentko', limit: 6 });
  res.render('gene-zentko', { recentArticles });
});

router.get('/terms', (req, res) => {
  res.render('terms');
});

// Simple one-click unsubscribe — matches the promise already made in the
// Privacy Policy ("unsubscribe using the link in any newsletter email"),
// which wasn't actually wired up to anything until now. No confirmation
// step on purpose: a second "are you sure" page is exactly the kind of
// friction CAN-SPAM's one-click requirement is meant to prevent.
router.get('/unsubscribe', async (req, res) => {
  const { email } = req.query;
  let message = 'Please provide a valid email address to unsubscribe.';

  if (email && email.includes('@') && supabase) {
    const { error } = await supabase
      .from('subscribers')
      .update({ active: false })
      .eq('email', email.toLowerCase().trim());
    message = error
      ? 'Something went wrong — please try again, or just ignore future emails.'
      : `${email} has been unsubscribed and won't receive any more emails from us.`;
  }

  res.render('unsubscribe', { message });
});

function subscribeReturnPath(returnTo) {
  const raw = String(returnTo || '/').trim() || '/';
  // Only allow same-site relative paths (block open redirects).
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return '/';
  return raw.split('?')[0].slice(0, 200) || '/';
}

function redirectAfterSubscribe(res, returnTo, status) {
  const path = subscribeReturnPath(returnTo);
  const joiner = path.includes('?') ? '&' : '?';
  if (status === '1') {
    res.cookie('fb_newsletter', '1', { maxAge: 31536000 * 1000, sameSite: 'lax', path: '/' });
  }
  return res.redirect(`${path}${joiner}subscribed=${status}`);
}

router.post('/subscribe', async (req, res) => {
  const { email, website, form_rendered_at, return_to: returnTo } = req.body;
  if (!email || !email.includes('@')) {
    return redirectAfterSubscribe(res, returnTo, 'error');
  }

  // Anti-bot checks. Both fail silently with the normal "success" redirect —
  // never a distinct error — so a bot can't tell its submission was caught
  // and adjust. A real visitor never sees or triggers either of these.
  const honeypotFilled = website && website.trim().length > 0;
  const renderedAt = parseInt(form_rendered_at, 10) || 0;
  const submittedTooFast = renderedAt > 0 && Date.now() - renderedAt < 3000;
  if (honeypotFilled || submittedTooFast) {
    return redirectAfterSubscribe(res, returnTo, '1');
  }

  const normalizedEmail = email.toLowerCase().trim();
  if (supabase) {
    const { error } = await supabase.from('subscribers').upsert(
      { email: normalizedEmail, active: true },
      { onConflict: 'email' }
    );
    if (error) {
      console.error('Newsletter signup error:', error.message);
      return redirectAfterSubscribe(res, returnTo, 'error');
    }
  }

  // Automated welcome email + nurture schedule (Resend). Never block signup UX.
  afterSubscribeWelcome(supabase, normalizedEmail).catch((err) => {
    console.error('Welcome email error:', err.message);
  });

  return redirectAfterSubscribe(res, returnTo, '1');
});

function escapeXml(str) {
  return (str || '').replace(/[<>&'"]/g, (c) => ({
    '<': '&lt;',
    '>': '&gt;',
    '&': '&amp;',
    "'": '&apos;',
    '"': '&quot;',
  }[c]));
}

function cdata(str) {
  return `<![CDATA[${(str || '').replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
}

function guessImageMime(url) {
  if (!url) return 'image/jpeg';
  if (url.endsWith('.png')) return 'image/png';
  if (url.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

// Full-content RSS feed of real site articles — this is what Flipboard (and
// similar RSS-based distribution platforms) needs to pull from. Flipboard
// specifically requires: full content (not just an excerpt), at least one
// image per item, and enough items in the feed for review. All handled here.
router.get('/feed.xml', async (req, res) => {
  const siteUrl = process.env.SITE_URL || 'https://thefloridabuzz.com';
  const articles = (await getArticles({ limit: 50 })).filter((a) => !a.slug.startsWith('sample-'));

  const items = articles
    .map((a) => {
      const url = `${siteUrl}/article/${a.slug}`;
      const pubDate = new Date(a.published_at).toUTCString();
      // Serve the stored image without the quota-limited transformation service.
      const image = new URL(a.image_url || placeholderImg(a.category), siteUrl).href;
      const fullBody = image ? `<img src="${escapeXml(image)}" alt="${escapeXml(a.title)}" />\n${prepareArticleForDisplay(a).body_html}` : prepareArticleForDisplay(a).body_html;

      return `  <item>
    <title>${escapeXml(a.title)}</title>
    <link>${url}</link>
    <guid isPermaLink="true">${url}</guid>
    <pubDate>${pubDate}</pubDate>
    <category>${escapeXml(CATEGORY_LABELS[a.category] || a.category)}</category>
    <description>${cdata(a.dek)}</description>
    <content:encoded>${cdata(fullBody)}</content:encoded>
    ${image ? `<enclosure url="${escapeXml(image)}" type="${guessImageMime(image)}" length="0" />` : ''}
  </item>`;
    })
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:media="http://search.yahoo.com/mrss/">
<channel>
  <title>The Florida Buzz</title>
  <link>${siteUrl}</link>
  <description>Florida travel, theme parks, beaches, and lifestyle news and guides.</description>
  <language>en-us</language>
  <atom:link xmlns:atom="http://www.w3.org/2005/Atom" href="${siteUrl}/feed.xml" rel="self" type="application/rss+xml" />
${items}
</channel>
</rss>`;

  res.set('Content-Type', 'application/rss+xml; charset=UTF-8');
  res.send(xml);
});

function getSitemapBuilder() {
  if (!router._sitemapBuilder) {
    const siteUrl = process.env.SITE_URL || 'https://thefloridabuzz.com';
    router._sitemapBuilder = createSitemapBuilder({
      siteUrl,
      categoryOrder: CATEGORY_ORDER,
      cityOrder: CITY_ORDER,
      pillars: PILLARS,
      diningParks: DINING_PARK_LABELS,
      fetchArticles: () => articlesQuery.fetchAllIndexableArticles({ batchSize: 500 }),
      fetchPodcastEntries: async () => {
        try {
          return await require('../lib/podcasts').sitemapEntries(process.env);
        } catch (err) {
          console.error('[sitemap] podcast entries skipped:', err.message);
          return [];
        }
      },
    });
  }
  return router._sitemapBuilder;
}

async function sendSitemapResult(req, res, pick) {
  const builder = getSitemapBuilder();
  const result = await builder.getBundle({ allowStale: true });
  if (!result.ok) {
    logRequestOutcome({
      status: 503,
      routeType: 'sitemap',
      errorCategory: 'sitemap_build',
      message: result.error?.message || 'sitemap unavailable',
    });
    res.set('Retry-After', '300');
    res.set('Cache-Control', 'no-store');
    return res.status(503).type('text/plain').send('Sitemap temporarily unavailable');
  }
  recordSitemapUrlCount(result.bundle.urlCount);
  if (result.stale) res.set('X-Sitemap-Stale', '1');
  res.set('Content-Type', 'application/xml; charset=utf-8');
  res.set('Cache-Control', result.stale ? 'no-store' : 'public, max-age=300');
  return res.send(pick(result.bundle));
}

router.get('/sitemap.xml', async (req, res) => {
  return sendSitemapResult(req, res, (b) => b.indexXml);
});

router.get('/sitemap-static.xml', async (req, res) => {
  return sendSitemapResult(req, res, (b) => b.staticXml);
});

router.get('/sitemap-recent.xml', async (req, res) => {
  return sendSitemapResult(req, res, (b) => b.recentXml || b.articleXml[0] || '');
});

router.get('/sitemap-articles-:n.xml', async (req, res) => {
  const n = Number(req.params.n);
  if (!Number.isInteger(n) || n < 1) return render404(req, res, { routeType: 'sitemap' });
  const builder = getSitemapBuilder();
  const result = await builder.getBundle({ allowStale: true });
  if (!result.ok) {
    logRequestOutcome({
      status: 503,
      routeType: 'sitemap',
      errorCategory: 'sitemap_build',
      message: result.error?.message || 'sitemap unavailable',
    });
    res.set('Retry-After', '300');
    res.set('Cache-Control', 'no-store');
    return res.status(503).type('text/plain').send('Sitemap temporarily unavailable');
  }
  const xml = result.bundle.articleXml[n - 1];
  if (!xml) return render404(req, res, { routeType: 'sitemap' });
  recordSitemapUrlCount(result.bundle.urlCount);
  if (result.stale) res.set('X-Sitemap-Stale', '1');
  res.set('Content-Type', 'application/xml; charset=utf-8');
  res.set('Cache-Control', result.stale ? 'no-store' : 'public, max-age=300');
  return res.send(xml);
});

router.get('/robots.txt', (req, res) => {
  const siteUrl = process.env.SITE_URL || 'https://thefloridabuzz.com';
  res.set('Content-Type', 'text/plain');
  res.send(`User-agent: *
Allow: /
Disallow: /admin/
Disallow: /internal/

Sitemap: ${siteUrl}/sitemap.xml`);
});

// Required by AdSense once approved. ADSENSE_CLIENT_ID should be the full
// value Google gives you, like "ca-pub-1234567890123456" — this route pulls
// out just the "pub-..." part ads.txt expects. Returns an empty file (still
// valid) until the env var is set, so this is safe to deploy ahead of time.
router.get('/ads.txt', (req, res) => {
  res.set('Content-Type', 'text/plain');
  const clientId = process.env.ADSENSE_CLIENT_ID; // e.g. "ca-pub-1234567890123456"
  if (!clientId) return res.send('');
  const pubId = clientId.replace(/^ca-/, '');
  res.send(`google.com, ${pubId}, DIRECT, f08c47fec0942fa0`);
});

// Simple password-gated form to manually trigger evergreen guide generation
// on a specific topic, instead of waiting for the random daily picker or
// running commands by hand in the DigitalOcean console. Protected by
// ADMIN_PASSWORD env var — set that before using this in production.
router.get('/admin/submit-topic', (req, res) => {
  const { key } = req.query;

  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) {
    return render404(req, res);
  }

  res.render('admin-submit-topic', {
    categoryLabels: CATEGORY_LABELS,
    result: null,
    error: null,
    adminKey: key,
  });
});

// Pinterest access tokens expire (~30 days) and the quick "Generate Access
// Tokens" button on Pinterest's own developer dashboard only grants read
// scopes, not the pins:write scope actually needed to post. These two routes
// do the full OAuth flow so getting a fresh working token is "click a link,
// copy what it shows you" instead of a manual API exchange.
// One-time setup: add PINTEREST_APP_ID and PINTEREST_APP_SECRET (from the
// Pinterest developer app page) as env vars, and register
// {SITE_URL}/admin/pinterest-callback as a Redirect URI on that same page.
router.get('/admin/pinterest-auth', (req, res) => {
  const { key } = req.query;
  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) {
    return render404(req, res);
  }
  if (!process.env.PINTEREST_APP_ID) {
    return res.send('PINTEREST_APP_ID env var is not set — add it first, then reload this page.');
  }
  const siteUrl = process.env.SITE_URL || 'https://thefloridabuzz.com';
  const redirectUri = `${siteUrl}/admin/pinterest-callback`;
  const scope = 'pins:read,pins:write,boards:read,boards:write';
  const authUrl = `https://www.pinterest.com/oauth/?client_id=${encodeURIComponent(process.env.PINTEREST_APP_ID)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${encodeURIComponent(scope)}&state=${key}`;
  res.redirect(authUrl);
});

router.get('/admin/pinterest-callback', async (req, res) => {
  const { code, state, error, error_description } = req.query;
  if (!process.env.ADMIN_PASSWORD || state !== process.env.ADMIN_PASSWORD) {
    return render404(req, res);
  }
  if (error) {
    return res.send(`Pinterest returned an error: ${error} — ${error_description || ''}`);
  }
  if (!code) {
    return res.send('No authorization code came back from Pinterest. Try the auth link again.');
  }
  if (!process.env.PINTEREST_APP_ID || !process.env.PINTEREST_APP_SECRET) {
    return res.send('PINTEREST_APP_ID / PINTEREST_APP_SECRET env vars are not set.');
  }
  try {
    const siteUrl = process.env.SITE_URL || 'https://thefloridabuzz.com';
    const redirectUri = `${siteUrl}/admin/pinterest-callback`;
    const basicAuth = Buffer.from(`${process.env.PINTEREST_APP_ID}:${process.env.PINTEREST_APP_SECRET}`).toString('base64');
    const tokenRes = await fetch('https://api.pinterest.com/v5/oauth/token', {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      }),
    });
    const data = await tokenRes.json();
    if (!tokenRes.ok) {
      return res.send(`<pre>Pinterest token exchange failed:\n${JSON.stringify(data, null, 2)}</pre>`);
    }
    res.send(`
      <pre style="white-space:pre-wrap;font-family:monospace;padding:20px;">
Success! Update these env vars in DigitalOcean App Platform, then redeploy:

PINTEREST_ACCESS_TOKEN=${data.access_token}
PINTEREST_REFRESH_TOKEN=${data.refresh_token}

Also confirm these stay set (needed for auto-renew + posting):
PINTEREST_APP_ID / PINTEREST_APP_SECRET / PINTEREST_BOARD_ID
PINTEREST_USE_SANDBOX must be unset or false for the live board.

(access_token expires in ~${Math.round((data.expires_in || 0) / 86400)} days, but once
PINTEREST_REFRESH_TOKEN + APP_ID + APP_SECRET are set, the app auto-renews
the access token each run — you shouldn't need to do this again.)

After redeploy, verify with /admin/test-pinterest?key=...
      </pre>
    `);
  } catch (err) {
    res.send(`Token exchange request failed: ${err.message}`);
  }
});

// Browser-friendly version of scripts/test-pinterest.js — creates one real
// test pin on your Florida Buzz board and shows the result on screen, no
// terminal/console needed. Safe to run any time; delete the test pin from
// Pinterest afterward if you don't want it cluttering the board.
router.get('/admin/test-pinterest', async (req, res) => {
  const { key } = req.query;
  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) {
    return render404(req, res);
  }
  if (!process.env.PINTEREST_BOARD_ID) {
    return res.send('PINTEREST_BOARD_ID env var is not set — nothing to test.');
  }
  try {
    const result = await createPin({
      imageUrl: 'https://thefloridabuzz.com/apple-touch-icon.png',
      title: 'Florida Buzz — Test Pin',
      description: 'This is a one-time test pin to confirm the Pinterest integration is working correctly. Safe to delete.',
      link: 'https://thefloridabuzz.com',
    });
    res.send(`<pre style="white-space:pre-wrap;font-family:monospace;padding:20px;">Success! Pin created — check your "Florida Buzz" board on Pinterest.\n\n${JSON.stringify(result, null, 2)}</pre>`);
  } catch (err) {
    res.send(`<pre style="white-space:pre-wrap;font-family:monospace;padding:20px;">Failed: ${err.message}</pre>`);
  }
});

// One-time (well, re-runnable) job to shrink every existing AI-generated
// image that's still an uncompressed PNG down to a resized, compressed JPEG —
// fixes the page-weight/LCP problem for already-published content, not just
// new content going forward. Runs in the background since 800+ images will
// take well past any HTTP timeout; check the DigitalOcean runtime logs to
// watch progress, or just re-visit this URL later — it's safe to re-run,
// since already-reprocessed images are no longer PNGs and get skipped.
router.get('/admin/reprocess-images', (req, res) => {
  const { key, dryRun } = req.query;
  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) {
    return render404(req, res);
  }

  const scriptPath = path.join(__dirname, '..', 'scripts', 'reprocess-images.js');
  const child = spawn('node', [scriptPath], {
    env: {
      ...process.env,
      DRY_RUN: dryRun === 'true' ? 'true' : 'false',
    },
    detached: true,
    stdio: 'inherit',
  });
  child.unref();

  res.send(`
    <pre style="white-space:pre-wrap;font-family:monospace;padding:20px;">
Started reprocessing images in the background${dryRun === 'true' ? ' (DRY RUN — nothing will actually change)' : ''}.

This could take a while with 800+ images (roughly 300ms between each, so
maybe 5-10 minutes total). Check your DigitalOcean app's runtime logs to
watch progress, or just check back on the site later.

Safe to leave running and safe to re-run later — already-reprocessed images
are no longer PNGs, so they get automatically skipped on any future run.
    </pre>
  `);
});

// Kick a Facebook park Reel in the **main app process** (same path as the
// 10:30am tip / 7:00pm Disney-news cron). Prefer this over DigitalOcean Console.
// Watch Runtime Logs for progress; check post_log for park-reel:<mode>:<slug>.
// Optional: ?mode=tip (default) or ?mode=disney-news
router.get('/admin/facebook-park-reel', (req, res) => {
  const { key, dryRun, mode } = req.query;
  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) {
    return render404(req, res);
  }
  if (!process.env.FB_PAGE_ID || !process.env.FB_PAGE_ACCESS_TOKEN) {
    return res.status(500).type('text').send('FB_PAGE_ID / FB_PAGE_ACCESS_TOKEN are not configured.');
  }
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    return res.status(500).type('text').send('Supabase is not configured.');
  }

  const { normalizeParkReelMode } = require('../lib/facebookParkReel');
  const reelMode = normalizeParkReelMode(mode || 'tip');
  const publish = dryRun === 'true' ? 'false' : 'true';
  const scriptPath = path.join(__dirname, '..', 'scripts', 'facebook-park-reel.js');
  const child = spawn('node', [scriptPath], {
    env: {
      ...process.env,
      DRY_RUN: dryRun === 'true' ? 'true' : 'false',
      FB_PARK_REEL_PUBLISH: publish,
      FB_PARK_REEL_MODE: reelMode,
    },
    detached: true,
    stdio: 'inherit',
  });
  child.unref();

  res.send(`
    <pre style="white-space:pre-wrap;font-family:monospace;padding:20px;">
Started Facebook park Reel in the background
  mode=${reelMode}${dryRun === 'true' ? ' (DRY RUN — render only, no Meta post)' : ' (PUBLISH to Facebook)'}

This runs in the live app (same as the 10:30am tip / 7:00pm Disney news cron) — not the DO Console sandbox.

Watch DigitalOcean → Runtime Logs for:
  Park Reel candidate [mode]…
  Opener: Here's another … / Here's the latest Disney news…
  Public URL (Supabase…
  === Run complete ===

Success also lands in post_log as park-reel:${reelMode}:&lt;slug&gt;.
Use ?mode=tip or ?mode=disney-news.
    </pre>
  `);
});

// Generate OpenAI article images for evergreen guides that were saved without one
// (e.g. bulk-seeded intent guides). Safe to re-run — skips guides that already
// have image_url set.
router.get('/admin/generate-guide-images', (req, res) => {
  const { key, dryRun } = req.query;
  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) {
    return render404(req, res);
  }
  if (!process.env.OPENAI_API_KEY) {
    return res.status(500).type('text').send('OPENAI_API_KEY is not configured on this app.');
  }

  const scriptPath = path.join(__dirname, '..', 'scripts', 'generate-guide-images.js');
  const child = spawn('node', [scriptPath], {
    env: {
      ...process.env,
      DRY_RUN: dryRun === 'true' ? 'true' : 'false',
    },
    detached: true,
    stdio: 'inherit',
  });
  child.unref();

  res.send(`
    <pre style="white-space:pre-wrap;font-family:monospace;padding:20px;">
Started generating missing guide images in the background${dryRun === 'true' ? ' (DRY RUN)' : ''}.

Uses gpt-image-1 + visual review for each evergreen guide with a null image_url.
Watch DigitalOcean runtime logs for progress. Safe to re-run — guides that already
have an image are skipped.
    </pre>
  `);
});

router.post('/admin/submit-topic', (req, res) => {
  const { key, category, topic, title } = req.body;

  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) {
    return render404(req, res);
  }

  if (!category || !topic || !title) {
    return res.render('admin-submit-topic', {
      categoryLabels: CATEGORY_LABELS,
      result: null,
      error: 'Please fill in category, topic, and title.',
      adminKey: key,
    });
  }

  // Fire the guide generator in the background and respond immediately —
  // research + writing + image generation can take a couple minutes, well
  // past a typical HTTP request timeout, so we don't wait for it here.
  const scriptPath = path.join(__dirname, '..', 'scripts', 'generate-guide.js');
  const child = spawn('node', [scriptPath], {
    env: {
      ...process.env,
      FORCE_CATEGORY: category,
      FORCE_TOPIC: topic,
      FORCE_TITLE: title,
    },
    detached: true,
    stdio: 'ignore',
  });
  child.unref();

  res.render('admin-submit-topic', {
    categoryLabels: CATEGORY_LABELS,
    result: `Started generating "${title}" in the background. This takes a couple minutes — check the site or your Facebook Page shortly to confirm it published.`,
    error: null,
    adminKey: key,
  });
});

// Config shared by the GET (renders the form) and POST (validates + spawns
// the writer) routes below. Each review type maps to the site category it
// publishes into (reviews aren't their own category — they're a content
// *type*, like evergreen guides, that lives inside whichever category
// actually fits the subject), plus the specific fields that type needs.
const REVIEW_TYPES = {
  restaurant: {
    label: 'Restaurant',
    category: 'food',
    fields: [
      { name: 'subject_name', label: 'Restaurant name & location', type: 'text' },
      { name: 'visits', label: 'Times eaten here / over what span', type: 'text' },
      { name: 'standout_dishes', label: 'Standout dishes — what to order', type: 'textarea' },
      { name: 'skip', label: 'Anything to skip', type: 'textarea' },
      { name: 'atmosphere', label: 'Atmosphere & service notes', type: 'textarea' },
      { name: 'value', label: 'Value & who it\u2019s best for', type: 'textarea' },
    ],
  },
  attraction: {
    label: 'Attraction (New or Renovated)',
    category: 'theme-parks',
    fields: [
      { name: 'subject_name', label: 'Attraction name & location (park/land)', type: 'text' },
      { name: 'new_or_renovated', label: 'New, or renovated? If renovated, what changed?', type: 'textarea' },
      { name: 'visits', label: 'Times ridden / since when', type: 'text' },
      { name: 'standout', label: 'What stands out (theming, story, intensity)', type: 'textarea' },
      { name: 'falls_flat', label: 'Anything that falls flat', type: 'textarea' },
      { name: 'practical', label: 'Wait times, best time to ride, restrictions', type: 'textarea' },
      { name: 'value', label: 'Who it\u2019s best for (thrill level, age range)', type: 'textarea' },
    ],
  },
  resort: {
    label: 'Resort / Hotel',
    category: 'florida-living',
    fields: [
      { name: 'subject_name', label: 'Resort name & category (Value/Moderate/Deluxe)', type: 'text' },
      { name: 'visits', label: 'Times stayed / over what span', type: 'text' },
      { name: 'rooms', label: 'Rooms & theming — what stands out', type: 'textarea' },
      { name: 'amenities', label: 'Amenities & location (pools, dining, transport)', type: 'textarea' },
      { name: 'value', label: 'Value & who it\u2019s best for', type: 'textarea' },
    ],
  },
  cruise: {
    label: 'Disney Cruise',
    category: 'cruises',
    fields: [
      { name: 'subject_name', label: 'Ship, itinerary & length of cruise', type: 'text' },
      { name: 'visits', label: 'How many cruises / which ships', type: 'text' },
      { name: 'highlights', label: 'Onboard highlights (dining, entertainment, rooms)', type: 'textarea' },
      { name: 'castaway', label: 'Castaway Cay / Lookout Cay notes', type: 'textarea' },
      { name: 'value', label: 'Value & who it\u2019s best for', type: 'textarea' },
    ],
  },
};

// Web-form alternative to the docx templates — same questions, but with a
// type dropdown (so the right fields show for restaurant/attraction/resort/
// cruise) and a real photo upload instead of describing a photo in a doc.
// Reviewer roster — each entry's background is pre-filled into the form
// when that reviewer is selected, so it doesn't need retyping every time.
// Add a new entry here whenever another reviewer (e.g. a niece) joins.
const REVIEWERS = {
  'Gene Zentko': {
    background: 'I\u2019ve been going to Walt Disney World in Orlando every year for 50 years, since I was 18 months old. Since moving to Florida, I go up to a few times a week. I remember the openings of EPCOT, Hollywood Studios, and Animal Kingdom. I\u2019ve also been on several Disney cruises. My kids grew up going to Disney with me and are now 21 and 18.',
  },
};

// One-off way to confirm the newsletter sending domain actually works,
// without touching the real subscribers table or the daily digest logic.
// Visit /admin/test-email?key=...&to=you@example.com to send a single,
// real test email through whatever NEWSLETTER_FROM_EMAIL is currently set to.
router.get('/admin/test-email', async (req, res) => {
  const { key, to } = req.query;

  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) {
    return render404(req, res);
  }

  if (!to || !to.includes('@')) {
    return res.send('Add ?to=you@example.com to the URL to choose where the test email goes.');
  }

  try {
    const { sendEmail } = require('../lib/resend');
    await sendEmail({
      to,
      subject: 'Florida Buzz — test email',
      html: `<p>If you're reading this, your newsletter sending domain is fully wired up and working.</p><p>Sent from: ${process.env.NEWSLETTER_FROM_EMAIL || 'Florida Buzz <newsletter@thefloridabuzz.com> (default — NEWSLETTER_FROM_EMAIL not set yet)'}</p>`,
    });
    res.send(`Sent! Check ${to} (and its spam folder, just in case).`);
  } catch (err) {
    res.send(`Failed: ${err.message}`);
  }
});

// Sends the REAL daily digest template with real recent articles — but only
// to the one address you ask for, never to the actual subscribers table.
// Use this to see what subscribers would actually receive before trusting
// the live daily send.
router.get('/admin/preview-newsletter', async (req, res) => {
  const { key, to } = req.query;

  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) {
    return render404(req, res);
  }

  if (!to || !to.includes('@')) {
    return res.send('Add ?to=you@example.com to the URL to choose where the preview goes.');
  }

  if (!supabase) {
    return res.send('Supabase is not configured — cannot fetch articles for the preview.');
  }

  try {
    const { buildDigestHtml, buildDigestSubject, collectDigestContent } = require('../scripts/newsletter');
    const { sendEmail } = require('../lib/resend');
    const digest = await collectDigestContent(supabase);
    if (!digest) {
      return res.send('No articles/guides available for a preview right now.');
    }
    const unsubscribeUrl = `${process.env.SITE_URL}/unsubscribe?email=${encodeURIComponent(to)}`;
    const html = buildDigestHtml(digest, unsubscribeUrl);
    const subject = `[PREVIEW] ${buildDigestSubject(digest)}`;
    await sendEmail({ to, subject, html });
    res.send(`Sent a preview of the redesigned Disney-focused digest to ${to}.`);
  } catch (err) {
    res.send(`Failed: ${err.message}`);
  }
});

router.get('/admin/submit-review', (req, res) => {
  const { key } = req.query;

  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) {
    return render404(req, res);
  }

  res.render('admin-submit-review', {
    reviewTypes: REVIEW_TYPES,
    reviewers: REVIEWERS,
    result: null,
    error: null,
    adminKey: key,
  });
});

router.post('/admin/submit-review', reviewPhotoUpload.single('photo'), async (req, res) => {
  const { key, review_type, reviewer_name, reviewer_background, memory, rating } = req.body;

  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) {
    return render404(req, res);
  }

  const typeConfig = REVIEW_TYPES[review_type];
  const subjectName = req.body.subject_name;

  if (!typeConfig || !reviewer_name || !subjectName) {
    return res.render('admin-submit-review', {
      reviewTypes: REVIEW_TYPES,
      reviewers: REVIEWERS,
      result: null,
      error: 'Please choose a review type and fill in at least the reviewer name and subject name.',
      adminKey: key,
    });
  }

  // Only keep the fields that actually belong to this review type — anything
  // else in req.body (from other hidden fieldsets in the form) is ignored.
  const answers = {};
  typeConfig.fields.forEach((f) => {
    if (req.body[f.name]) answers[f.name] = req.body[f.name];
  });

  // The photo (if provided) has to be uploaded here, inside the request —
  // it can't be handed to the background script as raw bytes via env vars.
  // Same permanent storage used for every other article image.
  let photoUrl = null;
  if (req.file) {
    photoUrl = await storeGeneratedImage(req.file.buffer, `review-${Date.now()}.jpg`, req.file.mimetype || 'image/jpeg');
    if (!photoUrl) {
      console.error('  [warn] Review photo upload failed — falling back to an AI-generated image instead.');
    }
  }

  // Same reasoning as /admin/submit-topic: writing + posting to four
  // platforms takes longer than an HTTP request should wait for.
  const scriptPath = path.join(__dirname, '..', 'scripts', 'submit-review.js');
  const child = spawn('node', [scriptPath], {
    env: {
      ...process.env,
      REVIEW_TYPE: review_type,
      REVIEW_CATEGORY: typeConfig.category,
      REVIEWER_NAME: reviewer_name,
      REVIEWER_BACKGROUND: reviewer_background || '',
      SUBJECT_NAME: subjectName,
      MEMORY: memory || '',
      RATING: rating || '',
      ANSWERS_JSON: JSON.stringify(answers),
      PHOTO_URL: photoUrl || '',
    },
    detached: true,
    // 'inherit' (not 'ignore') so this script's console.log/console.error
    // output shows up in DigitalOcean's Runtime Logs — without this, a
    // failure in the background writer is completely invisible anywhere.
    stdio: 'inherit',
  });
  child.unref();

  res.render('admin-submit-review', {
    reviewTypes: REVIEW_TYPES,
    reviewers: REVIEWERS,
    result: `Started writing the ${typeConfig.label} review of "${subjectName}" in the background. This takes a minute or two — check the site or your Facebook Page shortly to confirm it published.`,
    error: null,
    adminKey: key,
  });
});

// Reporting dashboard showing post volume and success/failure per platform,
// for the last 24 hours and rolling 7 days. Reads from post_log, which is
// written automatically by lib/facebook.js, lib/pinterest.js,
// lib/instagram.js, and lib/threads.js on every real post attempt.
// Password-gated the same way as /admin/submit-topic.
const PLATFORMS = ['facebook', 'instagram', 'pinterest', 'threads'];

router.get('/admin/post-report', async (req, res) => {
  const { key } = req.query;

  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) {
    return render404(req, res);
  }

  let logs = [];
  if (supabase) {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabase
      .from('post_log')
      .select('platform, status, detail, created_at')
      .gte('created_at', sevenDaysAgo)
      .order('created_at', { ascending: false });
    if (error) {
      console.error(`  [error] Could not fetch post_log: ${error.message}`);
    } else {
      logs = data || [];
    }
  }

  const oneDayAgoMs = Date.now() - 24 * 60 * 60 * 1000;

  const summary = {};
  PLATFORMS.forEach((platform) => {
    summary[platform] = {
      last24h: { success: 0, failed: 0 },
      last7d: { success: 0, failed: 0 },
    };
  });

  logs.forEach((row) => {
    if (!summary[row.platform]) return; // ignore unexpected platform values
    const bucket = summary[row.platform];
    const isRecent = new Date(row.created_at).getTime() >= oneDayAgoMs;
    const statusKey = row.status === 'success' ? 'success' : 'failed';
    bucket.last7d[statusKey] += 1;
    if (isRecent) bucket.last24h[statusKey] += 1;
  });

  const recentFailures = logs.filter((row) => row.status === 'failed').slice(0, 20);

  // Content stats: total articles/guides published, category breakdown, and
  // a milestone tracker — shown alongside the posting stats on this same
  // dashboard rather than as a separate page.
  let totalArticles = 0;
  let totalGuides = 0;
  let categoryBreakdown = [];
  let last7DaysContent = 0;
  let last30DaysContent = 0;

  if (supabase) {
    const { count: allCount } = await supabase
      .from('articles')
      .select('*', { count: 'exact', head: true });
    totalArticles = allCount || 0;

    const { count: guideCount } = await supabase
      .from('articles')
      .select('*', { count: 'exact', head: true })
      .eq('is_evergreen', true);
    totalGuides = guideCount || 0;

    const sevenDaysAgoDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const thirtyDaysAgoDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const { count: week } = await supabase
      .from('articles')
      .select('*', { count: 'exact', head: true })
      .gte('published_at', sevenDaysAgoDate);
    last7DaysContent = week || 0;

    const { count: month } = await supabase
      .from('articles')
      .select('*', { count: 'exact', head: true })
      .gte('published_at', thirtyDaysAgoDate);
    last30DaysContent = month || 0;

    categoryBreakdown = await Promise.all(
      CATEGORY_ORDER.map(async (cat) => {
        const { count } = await supabase
          .from('articles')
          .select('*', { count: 'exact', head: true })
          .eq('category', cat);
        return { category: cat, label: CATEGORY_LABELS[cat], count: count || 0 };
      })
    );
    categoryBreakdown.sort((a, b) => b.count - a.count);
  }

  function nextMilestone(n) {
    const milestones = [50, 100, 250, 500, 750, 1000, 1500, 2000, 2500, 5000, 7500, 10000];
    return milestones.find((m) => m > n) || Math.ceil((n + 1) / 5000) * 5000;
  }

  // 404 stats: top broken paths in the last 30 days, so broken links can be
  // found directly here instead of digging through GA4/Search Console.
  let top404s = [];
  let total404sLast7d = 0;
  if (supabase) {
    const thirtyDaysAgoFor404 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const sevenDaysAgoFor404 = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    const { data: notFoundRows } = await supabase
      .from('not_found_log')
      .select('path, referrer, created_at')
      .gte('created_at', thirtyDaysAgoFor404)
      .order('created_at', { ascending: false });

    const rows = notFoundRows || [];
    total404sLast7d = rows.filter((r) => r.created_at >= sevenDaysAgoFor404).length;

    // Automated vulnerability-scanning bots constantly probe every public
    // website for common WordPress/CMS exploit paths (wp-login.php,
    // wp-admin, random .php file guesses, etc.) — this happens to every
    // site on the internet regardless of what it's built on, and Florida
    // Buzz is Node/Express, so none of it was ever going to find anything.
    // Without filtering it out, this bot noise drowns out genuine broken
    // content links (the actual thing this report exists to catch) since
    // bots hit guessed paths far more repetitively than real visitors hit
    // any single broken article link.
    const isBotNoise = (p) =>
      /\.php$/i.test(p) ||
      /^\/wp-/i.test(p) ||
      /wp-content|wp-includes|wp-admin/i.test(p) ||
      /^\/apple-touch-icon/i.test(p) ||
      /^\/favicon/i.test(p) ||
      /\.(env|git|sql|bak|asp|aspx|jsp)$/i.test(p);

    const contentRows = rows.filter((r) => !isBotNoise(r.path));

    const counts = {};
    contentRows.forEach((r) => {
      if (!counts[r.path]) counts[r.path] = { path: r.path, count: 0, lastSeen: r.created_at, referrer: r.referrer };
      counts[r.path].count += 1;
    });
    top404s = Object.values(counts).sort((a, b) => b.count - a.count).slice(0, 15);
  }

  res.render('admin-post-report', {
    summary,
    platforms: PLATFORMS,
    recentFailures,
    hasData: !!supabase,
    adminKey: key,
    totalArticles,
    totalGuides,
    totalNews: totalArticles - totalGuides,
    categoryBreakdown,
    last7DaysContent,
    last30DaysContent,
    nextArticleMilestone: nextMilestone(totalArticles),
    top404s,
    total404sLast7d,
  });
});

// Live theme park wait times, powered by the free Queue Times API
// (https://queue-times.com). Their terms require a visible "Powered by
// Queue-Times.com" attribution link — kept in the wait-times.ejs template.
// Data refreshes every 5 minutes on their end, so we cache server-side for
// 2 minutes rather than re-fetching on every single page load or client
// poll — keeps us a good API citizen and keeps the page fast.
const WAIT_TIME_PARKS = [
  { id: 6, name: 'Magic Kingdom' },
  { id: 5, name: 'EPCOT' },
  { id: 7, name: 'Hollywood Studios' },
  { id: 8, name: 'Animal Kingdom' },
  { id: 65, name: 'Universal Studios Florida' },
  { id: 64, name: 'Islands of Adventure' },
  { id: 334, name: 'Epic Universe' },
];

const WAIT_TIMES_CACHE_MS = 2 * 60 * 1000; // 2 minutes
let waitTimesCache = { data: null, fetchedAt: 0 };

async function fetchWaitTimesFresh() {
  return Promise.all(
    WAIT_TIME_PARKS.map(async (park) => {
      try {
        const res = await fetch(`https://queue-times.com/parks/${park.id}/queue_times.json`);
        if (!res.ok) return { ...park, lands: [], rides: [], error: true };
        const data = await res.json();
        return { ...park, lands: data.lands || [], rides: data.rides || [] };
      } catch {
        return { ...park, lands: [], rides: [], error: true };
      }
    })
  );
}

async function getWaitTimes() {
  const now = Date.now();
  if (!waitTimesCache.data || now - waitTimesCache.fetchedAt > WAIT_TIMES_CACHE_MS) {
    try {
      waitTimesCache = { data: await fetchWaitTimesFresh(), fetchedAt: now };
    } catch (err) {
      console.error(`  [error] Could not fetch wait times: ${err.message}`);
    }
  }
  return waitTimesCache;
}

router.get('/wait-times', async (req, res) => {
  const { data, fetchedAt } = await getWaitTimes();
  res.render('wait-times', {
    parks: data || [],
    fetchedAt,
    planningOffers: getActiveOffers(process.env, { placement: 'wait-times', limit: 2 }),
    categoryLabels: CATEGORY_LABELS,
  });
});

// Client-side polling hits this for live updates without a full page reload.
router.get('/api/wait-times', async (req, res) => {
  const { data, fetchedAt } = await getWaitTimes();
  if (!data) return res.status(502).json({ error: 'Could not fetch wait times right now.' });
  res.set('Cache-Control', 'no-store');
  res.json({ parks: data, fetchedAt });
});

// Dining directory: filterable restaurant listings per park, populated
// separately by scripts/generate-dining-directory.js (run manually, not on
// a schedule — see that file's comments for how to (re)populate a park).
const DINING_PARK_LABELS = {
  'magic-kingdom': 'Magic Kingdom',
  epcot: 'EPCOT',
  'hollywood-studios': "Disney's Hollywood Studios",
  'animal-kingdom': "Disney's Animal Kingdom",
  resorts: 'Disney Resort Hotels',
};

router.get('/dining', async (req, res) => {
  let availableParks = [];
  if (supabase) {
    const { data } = await supabase.from('restaurants').select('park');
    availableParks = [...new Set((data || []).map((r) => r.park))];
  }
  res.render('dining-hub', {
    parkLabels: DINING_PARK_LABELS,
    availableParks,
    categoryLabels: CATEGORY_LABELS,
  });
});

router.get('/dining/:park', async (req, res) => {
  const { park } = req.params;
  if (!DINING_PARK_LABELS[park]) return render404(req, res);

  let restaurants = [];
  if (supabase) {
    const { data, error } = await supabase
      .from('restaurants')
      .select('*')
      .eq('park', park)
      .order('name', { ascending: true });
    if (error) {
      console.error(`  [error] Could not fetch restaurants for ${park}: ${error.message}`);
    } else {
      restaurants = data || [];
    }
  }

  res.render('dining', {
    park,
    parkLabel: DINING_PARK_LABELS[park],
    restaurants,
    categoryLabels: CATEGORY_LABELS,
  });
});

// Printable/downloadable Disney day-planner — helps people organize a plan
// (dining reservations, Lightning Lane times, must-do rides) into a clean
// schedule BEFORE their trip, since Disney's own Genie itinerary tool only
// works same-day with live wait times. Entirely client-side — nothing typed
// into the form is saved server-side. Ride and dining options come from the
// same real data already powering /wait-times and /dining, so the dropdowns
// are actual current ride/restaurant names, not a hand-maintained list.
const PARK_NAME_TO_DINING_SLUG = {
  'Magic Kingdom': 'magic-kingdom',
  EPCOT: 'epcot',
  'Hollywood Studios': 'hollywood-studios',
  'Animal Kingdom': 'animal-kingdom',
  // Universal parks intentionally have no entry here — the dining directory
  // only covers Disney parks/resorts right now, so those fields just fall
  // back to free typing (no matching datalist options), same as any park
  // where dining data hasn't been populated yet.
};

router.get('/planner', async (req, res) => {
  const { data: waitTimesData } = await getWaitTimes();

  // Each entry is { name, land } now, not just a name — the land is what
  // lets the schedule-builder cluster wishlist rides with nearby fixed
  // appointments (dining/Lightning Lane) that happen to be in the same
  // themed area, instead of just tacking them onto the end of the day.
  const ridesByPark = {};
  (waitTimesData || []).forEach((park) => {
    const items = [];
    (park.lands || []).forEach((land) => (land.rides || []).forEach((r) => items.push({ name: r.name, land: land.name, waitTime: r.is_open ? r.wait_time : null })));
    (park.rides || []).forEach((r) => items.push({ name: r.name, land: null, waitTime: r.is_open ? r.wait_time : null }));
    ridesByPark[park.name] = items;
  });

  const diningByPark = {};
  const resortDining = [];
  if (supabase) {
    const { data: restaurants } = await supabase.from('restaurants').select('park, name, land').order('name');
    (restaurants || []).forEach((r) => {
      if (r.park === 'resorts') {
        // Resort dining (breakfast/dinner reservations at a hotel table-service
        // or signature restaurant) isn't tied to any single park — a guest
        // visiting Magic Kingdom that day might still have an 8am breakfast
        // reservation at a Grand Floridian restaurant beforehand. This is kept
        // separate from diningByPark and made available regardless of which
        // park is selected for that day, rather than filtered out entirely.
        resortDining.push({ name: r.name, land: r.land });
        return;
      }
      const parkDisplayName = Object.keys(PARK_NAME_TO_DINING_SLUG).find(
        (name) => PARK_NAME_TO_DINING_SLUG[name] === r.park
      );
      if (!parkDisplayName) return;
      if (!diningByPark[parkDisplayName]) diningByPark[parkDisplayName] = [];
      diningByPark[parkDisplayName].push({ name: r.name, land: r.land });
    });
  }

  res.render('planner', {
    categoryLabels: CATEGORY_LABELS,
    ridesByPark,
    diningByPark,
    resortDining,
    planningOffers: getActiveOffers(process.env, { placement: 'planner', limit: 2 }),
  });
});

module.exports = router;
