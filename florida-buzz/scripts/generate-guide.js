require('dotenv').config();
const { supabase } = require('../lib/supabase');
const { generateStructuredTextWithResearch } = require('../lib/aiText');
const { guide: guideSchema, topic: topicSchema } = require('../lib/aiSchemas');
const { validateGuide, validateTopic } = require('../lib/contentValidation');
const { generateArticleImage } = require('../lib/imageGen');
const { createPin } = require('../lib/pinterest');
const { postToRoutedFacebookPages } = require('../lib/facebook');
const { decideFacebookDistribution, getFacebookCadenceConfig } = require('../lib/facebookDistribution');
const {
  applyFacebookFeedDecision,
  loadPendingFacebookFeedPosts,
  markFacebookFeedResolved,
} = require('../lib/facebookFeedQueue');
const { normalizePinCopy, toFacebookFeedCaption } = require('../lib/socialCopy');
const { crossPostToOtherChannels } = require('../lib/crossPostSocial');
const { notifyIndexNow } = require('../lib/indexnow');
const { createArticlesQuery } = require('../lib/articlesQuery');
const { appendGuideSources } = require('../lib/guideSources');

const DRY_RUN = process.env.DRY_RUN === 'true';
const SITE_URL = process.env.SITE_URL || 'https://thefloridabuzz.com';

// Manual topic override: set these three env vars together to force today's
// run to write on a specific subject instead of letting the weighted
// category picker + AI topic picker choose. Useful for time-sensitive or
// fact-checked topics (e.g. policy pages you want live before a promo video
// goes out) rather than waiting for the random rotation to land on them.
// Example: FORCE_CATEGORY=theme-parks FORCE_TOPIC="How DAS registration works in 2026" FORCE_TITLE="Disney World DAS: How to Register in 2026" node scripts/generate-guide.js
const FORCE_CATEGORY = process.env.FORCE_CATEGORY || null;
const FORCE_TOPIC = process.env.FORCE_TOPIC || null;
const FORCE_TITLE = process.env.FORCE_TITLE || null;

const CATEGORY_WEIGHTS = {
  'theme-parks': 38,
  beaches: 18,
  events: 12,
  wildlife: 12,
  'travel-deals': 10,
  food: 6,
  'florida-living': 3,
  cruises: 2,
  space: 1,
};

// All evergreen guides publish under Gene Zentko (founder byline) — AdSense
// and trust reviewers treat anonymous "staff/team" evergreen pages as weaker.
const GUIDE_BYLINE = 'Gene Zentko';

// Which categories to pull from if a guide's own category doesn't have
// enough other guides yet to fill out a "Related Guides" block.
const CATEGORY_AFFINITY = {
  'theme-parks': ['food', 'events', 'florida-living'],
  beaches: ['wildlife', 'florida-living', 'events'],
  events: ['theme-parks', 'florida-living', 'food'],
  wildlife: ['beaches', 'florida-living', 'events'],
  food: ['theme-parks', 'florida-living', 'events'],
  'florida-living': ['events', 'food', 'beaches'],
  cruises: ['beaches', 'food', 'events'],
  space: ['theme-parks', 'events', 'florida-living'],
  'travel-deals': ['theme-parks', 'cruises', 'florida-living'],
};

const RELATED_GUIDES_COUNT = 3;

function pickByline(_category, _topicText) {
  return GUIDE_BYLINE;
}

function slugify(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 80);
}

function pickWeightedCategory() {
  const entries = Object.entries(CATEGORY_WEIGHTS);
  const total = entries.reduce((sum, [, w]) => sum + w, 0);
  let roll = Math.random() * total;
  for (const [category, weight] of entries) {
    if (roll < weight) return category;
    roll -= weight;
  }
  return entries[0][0];
}

async function getExistingGuides(client = supabase) {
  if (!client) throw new Error('Cannot choose a new guide topic without the existing guide catalog.');
  // Topic selection must see the entire archive, including older coverage.
  // Database failures must not masquerade as an empty catalog.
  const { articles } = await createArticlesQuery({ client }).queryArticles({ evergreenOnly: true });
  return articles.map(({ slug, title, dek, category }) => ({ slug, title, dek, category }));
}

// Picks up to `count` related guides for internal linking: same-category
// first (already most-recent-first from the query), then fills any
// remaining slots from affinity categories, most recent first.
function pickRelatedGuides(category, existingGuides, count = RELATED_GUIDES_COUNT) {
  const sameCategory = existingGuides.filter((g) => g.category === category);
  const picked = sameCategory.slice(0, count);

  if (picked.length < count) {
    const pickedSlugs = new Set(picked.map((g) => g.slug));
    const fallbackCategories = CATEGORY_AFFINITY[category] || [];
    for (const fallbackCategory of fallbackCategories) {
      if (picked.length >= count) break;
      const candidates = existingGuides.filter(
        (g) => g.category === fallbackCategory && !pickedSlugs.has(g.slug)
      );
      for (const candidate of candidates) {
        if (picked.length >= count) break;
        picked.push(candidate);
        pickedSlugs.add(candidate.slug);
      }
    }
  }

  return picked;
}

function escapeHtml(str) {
  return (str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildRelatedGuidesHtml(relatedGuides) {
  if (!relatedGuides.length) return '';
  const items = relatedGuides
    .map(
      (g) => `    <li><a href="/article/${g.slug}">${escapeHtml(g.title)}</a></li>`
    )
    .join('\n');
  return `\n<div class="related-guides">\n  <h3>You Might Also Like</h3>\n  <ul>\n${items}\n  </ul>\n</div>`;
}

function stripCitationTags(html) {
  if (!html) return html;
  return html.replace(/<cite[^>]*>([\s\S]*?)<\/cite>/gi, '$1');
}

const AMAZON_ASSOCIATES_TAG = process.env.AMAZON_ASSOCIATES_TAG || 'floridabuzz-20';

function convertAffiliateLinks(html) {
  if (!html) return html;
  return html.replace(/href="AFFILIATE_SEARCH:([^"]+)"/gi, (match, query) => {
    const cleanQuery = query.trim();
    const url = `https://www.amazon.com/s?k=${encodeURIComponent(cleanQuery)}&tag=${AMAZON_ASSOCIATES_TAG}`;
    return `href="${url}" target="_blank" rel="nofollow sponsored noopener"`;
  });
}

// Same placeholder mechanism as AFFILIATE_SEARCH above, for Undercover Tourist
// (theme park ticket affiliate, approved via CJ Affiliate ~Aug 2026). Uses CJ's
// Evergreen deep-link (link ID 15733832), which wraps a real Undercover Tourist
// destination URL via the standard CJ "?url=" deep-link parameter rather than
// pointing at one of CJ's hundreds of dated/expired promo-specific links.
const UNDERCOVER_TOURIST_BASE = process.env.UNDERCOVER_TOURIST_LINK || 'https://www.jdoqocy.com/click-101851476-15733832';
const UNDERCOVER_TOURIST_DESTINATIONS = {
  'disney': 'https://www.undercovertourist.com/disney/',
  'disney-world': 'https://www.undercovertourist.com/orlando/walt-disney-world-resort/',
  'universal': 'https://www.undercovertourist.com/universal/',
  'universal-orlando': 'https://www.undercovertourist.com/orlando/universal-orlando-resort/',
  'epic-universe': 'https://www.undercovertourist.com/epic-universe/',
  'seaworld': 'https://www.undercovertourist.com/orlando/seaworld-orlando-resort/',
  'legoland': 'https://www.undercovertourist.com/orlando/legoland-florida-resort/',
  'theme-parks': 'https://www.undercovertourist.com/theme-parks/',
  'orlando': 'https://www.undercovertourist.com/orlando/',
};

function convertUndercoverTouristLinks(html) {
  if (!html) return html;
  return html.replace(/href="AFFILIATE_UT:([^"]+)"/gi, (match, key) => {
    const cleanKey = key.trim().toLowerCase();
    const destination = UNDERCOVER_TOURIST_DESTINATIONS[cleanKey] || UNDERCOVER_TOURIST_DESTINATIONS['theme-parks'];
    const url = `${UNDERCOVER_TOURIST_BASE}?url=${encodeURIComponent(destination)}`;
    return `href="${url}" target="_blank" rel="nofollow sponsored noopener"`;
  });
}

// Rather than relying on the AI writer to organically mention ticket-buying (which
// guides about dining, ride strategy, hotels, etc. often never do), every theme-parks
// category guide gets this box appended automatically — guaranteed placement instead
// of AI discretion.
const UNDERCOVER_TOURIST_PARK_LABELS = {
  'disney-world': 'Walt Disney World',
  'universal-orlando': 'Universal Orlando',
  'epic-universe': 'Universal Epic Universe',
  'seaworld': 'SeaWorld Orlando',
  'legoland': 'LEGOLAND Florida',
  'theme-parks': 'Orlando theme park',
};

// Hotel/vacation-package destinations — only Disney and Universal currently sell
// bundled hotel+ticket packages through Undercover Tourist; SeaWorld/LEGOLAND fall
// back to the ticket page since no dedicated package page was found.
const UNDERCOVER_TOURIST_HOTEL_DESTINATIONS = {
  'disney-world': 'https://www.undercovertourist.com/disney-vacation-packages',
  'universal-orlando': 'https://www.undercovertourist.com/universal-vacation-packages/',
  'epic-universe': 'https://www.undercovertourist.com/universal-vacation-packages/',
};
const UNDERCOVER_TOURIST_CAR_RENTAL_URL = 'https://www.undercovertourist.com/car-rental/';

function detectParkKey(text) {
  const t = (text || '').toLowerCase();
  if (/epic universe/.test(t)) return 'epic-universe';
  if (/universal|islands of adventure|volcano bay|wizarding world/.test(t)) return 'universal-orlando';
  if (/seaworld|aquatica|discovery cove/.test(t)) return 'seaworld';
  if (/legoland/.test(t)) return 'legoland';
  if (/disney|magic kingdom|epcot|hollywood studios|animal kingdom|cinderella|space mountain|disney springs/.test(t)) return 'disney-world';
  return 'theme-parks';
}

// Which flavor of box to show — a dining/attraction guide should pitch tickets,
// a resort/hotel review should pitch the hotel package, a road-trip/rental guide
// should pitch the car rental page. Checked in this order since a guide can
// mention more than one.
function detectBoxVariant(text) {
  const t = (text || '').toLowerCase();
  if (/car rental|rental car/.test(t)) return 'car-rentals';
  if (/\bresort\b|\bhotel\b|where to stay|resort review/.test(t)) return 'hotel';
  return 'tickets';
}

function buildUndercoverTouristBox(key, variant) {
  const label = UNDERCOVER_TOURIST_PARK_LABELS[key] || UNDERCOVER_TOURIST_PARK_LABELS['theme-parks'];
  let destination;
  let ctaText;
  let bodyText;
  if (variant === 'car-rentals') {
    destination = UNDERCOVER_TOURIST_CAR_RENTAL_URL;
    ctaText = 'Compare Rental Rates';
    bodyText = 'Undercover Tourist partners with Alamo, Avis, Budget, Enterprise, and National for discounted rates when bundled with tickets or a hotel stay.';
  } else if (variant === 'hotel' && UNDERCOVER_TOURIST_HOTEL_DESTINATIONS[key]) {
    destination = UNDERCOVER_TOURIST_HOTEL_DESTINATIONS[key];
    ctaText = 'See Hotel + Ticket Deals';
    bodyText = `Undercover Tourist is an authorized seller of ${label} hotel and ticket packages, often with savings over booking direct.`;
  } else {
    destination = UNDERCOVER_TOURIST_DESTINATIONS[key] || UNDERCOVER_TOURIST_DESTINATIONS['theme-parks'];
    ctaText = 'Compare Ticket Prices';
    bodyText = `Undercover Tourist is an authorized seller of ${label} tickets, often at a discount off gate price.`;
  }
  const url = `${UNDERCOVER_TOURIST_BASE}?url=${encodeURIComponent(destination)}`;
  return `\n<div class="shop-box">\n  <div class="shop-box-text">\n    <p class="shop-box-eyebrow">Planning Your Trip</p>\n    <p>${bodyText}</p>\n  </div>\n  <a href="${url}" class="shop-box-cta" target="_blank" rel="nofollow sponsored noopener">${ctaText}</a>\n</div>\n`;
}

// Splits the guide's HTML on paragraph/list boundaries and drops the box in
// around the midpoint, rather than always at the very end — so it reads as
// part of the article instead of a tacked-on footer. Falls back to appending
// at the end if the content is too short to have a clean midpoint.
function insertBoxMidContent(html, boxHtml) {
  const parts = html.split(/(<\/p>|<\/ul>|<\/ol>)/i);
  const chunks = [];
  for (let i = 0; i < parts.length; i += 2) {
    chunks.push((parts[i] || '') + (parts[i + 1] || ''));
  }
  if (chunks.length < 4) return html + boxHtml;
  const insertAfter = Math.floor(chunks.length / 2);
  return chunks.slice(0, insertAfter + 1).join('') + boxHtml + chunks.slice(insertAfter + 1).join('');
}

// Guaranteed placement isn't limited to the theme-parks category anymore — a
// Disney resort review filed under florida-living, or a park-restaurant review
// filed under food, is just as relevant. The trigger is content (a specific park
// actually detected), not the category tag; category === 'theme-parks' still
// always gets a box even if detectParkKey falls back to the generic label.
function appendUndercoverTouristBox(html, category, contextText) {
  if (!html) return html;
  const key = detectParkKey(contextText);
  const isRelevant = category === 'theme-parks' || key !== 'theme-parks';
  if (!isRelevant) return html;
  const variant = detectBoxVariant(contextText);
  return insertBoxMidContent(html, buildUndercoverTouristBox(key, variant));
}

function detectHotelsDest(text) {
  const t = (text || '').toLowerCase();
  if (/port canaveral|cruise port|cape canaveral/.test(t)) return 'port-canaveral';
  if (/universal|epic universe|islands of adventure/.test(t)) return 'universal';
  if (/disney|magic kingdom|epcot|hollywood studios|animal kingdom|disney springs/.test(t)) return 'disney';
  if (/orlando|where to stay|hotel|resort/.test(t)) return 'orlando';
  return null;
}

function buildHotelsComBox(dest) {
  const siteUrl = (process.env.SITE_URL || 'https://thefloridabuzz.com').replace(/\/$/, '');
  const path = dest ? `${siteUrl}/go/hotels/${dest}` : `${siteUrl}/go/hotels`;
  const labels = {
    disney: 'hotels near Disney World',
    universal: 'hotels near Universal Orlando',
    'port-canaveral': 'hotels near Port Canaveral',
    orlando: 'Orlando hotels',
  };
  const label = labels[dest] || 'Florida hotels';
  return `\n<div class="shop-box">\n  <div class="shop-box-text">\n    <p class="shop-box-eyebrow">Where to Stay</p>\n    <p>Compare current rates for ${label} on Hotels.com — a Florida Buzz affiliate partner. If you book through our link, we may earn a commission at no extra cost to you.</p>\n  </div>\n  <a href="${path}" class="shop-box-cta" target="_blank" rel="nofollow sponsored noopener">Compare Hotels.com rates</a>\n</div>\n`;
}

function appendHotelsComBox(html, category, contextText) {
  if (!html) return html;
  const hotelIntent = category === 'theme-parks'
    || category === 'cruises'
    || category === 'travel-deals'
    || /\bhotel\b|where to stay|resort|port canaveral|cruise/.test((contextText || '').toLowerCase());
  if (!hotelIntent) return html;
  const dest = detectHotelsDest(contextText);
  return insertBoxMidContent(html, buildHotelsComBox(dest));
}

async function pickTopic(category, existingGuides) {
  const sameCategory = existingGuides.filter((g) => g.category === category).map((g) => g.title);
  const otherTitles = existingGuides.filter((g) => g.category !== category).map((g) => g.title);

  const system = `You are the topic editor for The Florida Buzz, a Florida travel and
lifestyle site. You pick ONE specific, high-search-intent evergreen guide topic for
today, within a given category. These are reference guides real travelers search for
while planning a Florida trip — practical and specific, not generic listicles.

Favor topics with genuine ongoing search demand: named systems, processes, or
comparisons people look up before a trip (how a specific park pass or access system
works, how to apply for a specific accommodation program, hotel comparisons on a named
resort property, cost-saving strategies, planning logistics). Referencing real park and
resort names (Walt Disney World, Universal Orlando Resort, etc.) in the topic is fine
and expected — this is standard travel journalism, not an endorsement or affiliation
claim.

Do not repeat or closely overlap with any topic already covered (listed below).

You may use a couple of web searches to sanity-check the topic is still current (e.g.
a program still exists, a policy hasn't obviously changed) before finalizing.

Respond ONLY with valid JSON, no markdown fences, no preamble:
{
  "topic": "string, the specific angle for today's guide",
  "working_title": "string, a draft title under 70 characters"
}`;

  const user = `Category for today: ${category}

Already-covered guides in this category:
${sameCategory.length ? sameCategory.map((t) => `- ${t}`).join('\n') : '(none yet)'}

Already-covered guides in other categories (for awareness, avoid near-duplicates):
${otherTitles.length ? otherTitles.map((t) => `- ${t}`).join('\n') : '(none yet)'}`;

  const { value } = await generateStructuredTextWithResearch(system, user, topicSchema, 500, 3);
  return validateTopic(value);
}

async function researchAndWriteGuide({ category, topic, workingTitle }) {
  const system = `You are a staff writer for The Florida Buzz, producing an evergreen
reference guide. Readers are actively planning a Florida trip and need CURRENT, ACCURATE
information — prices, hours, eligibility rules, and procedures change, so verify
specifics with web search rather than relying on memory. Search adaptively: start with
a few broad searches on the topic, then run targeted follow-up searches on any specific
fact (a price, a rule, a date, an official process) you're not fully certain of before
writing. Prefer official or primary sources (the park/resort's own site, official help
pages) over blogs when confirming procedural facts like eligibility or application steps.

Tone: warm, knowledgeable local-insider voice. Never breathless or clickbaity. Write
entirely original wording — never copy source text, even short phrases.

You may reference real, named parks, resorts, and their official programs or systems by
name (e.g. "Walt Disney World," "Universal Orlando Resort," a specific named pass or
access system) — this is standard factual travel journalism, not an endorsement or
affiliation claim. Do not claim any special access, insider status, or affiliation with
the parks. Where a rule or process could plausibly change over time, add a brief "check
current details before you go" caveat rather than stating it as permanently fixed.

For any specific product it would be natural to recommend (a lanyard, a portable
charger, a cooling towel, etc.), insert a link using this exact format instead of a
real product URL: <a href="AFFILIATE_SEARCH:short product search term" class="shop-link">
short descriptive text</a> — where "short product search term" is 2-4 plain words
someone would type into a shopping search bar (e.g. "polarized sunglasses" or
"water resistant phone pouch"), NOT a full sentence. Use at most 2-3 of these, only
where genuinely natural — don't force it.

Separately, whenever the guide naturally mentions buying, saving on, or planning theme
park tickets (Walt Disney World, Universal Orlando, SeaWorld Orlando, or LEGOLAND Florida),
link that mention using this format: <a href="AFFILIATE_UT:key" class="shop-link">short
descriptive text</a> — where "key" is exactly one of: disney, disney-world, universal,
universal-orlando, epic-universe, seaworld, legoland, theme-parks, orlando (pick the most
specific one that matches what's being discussed). Use at most 1-2 of these per guide,
only where a ticket/planning mention already exists naturally — never invent a ticket
recommendation just to place a link.

CRITICAL: body_html is published directly. Link changeable facts (prices, rules,
eligibility and procedures) to the supporting official page beside the claim, using
ordinary HTML anchors. Use only URLs actually returned by your live research; never
guess a URL. Supply the supporting pages in sources. Distinguish a researched guide
from firsthand experience; do not claim personal visits or human review. Do not include
tool citation indices, footnote markers or raw research annotations in the HTML.

Respond ONLY with valid JSON, no markdown fences, no preamble. Schema:
{
  "title": "string, under 70 characters",
  "dek": "string, one-sentence subhead, under 140 characters",
  "body_html": "string, well-structured guide as HTML using <p>, <h3>, and <ul>/<li> as needed, 500-900 words, ends with a brief practical tip or takeaway",
  "sources": [{ "title": "supporting official page title", "url": "exact URL consulted during research" }],
  "fb_caption": "string, Facebook photo caption: 1-2 punchy sentences plus a relevant emoji, then a short genuine comment invite (e.g. 'Which tip would you use first?') — no hashtags, no URL, no 'Full guide' / link teases",
  "pin_title": "string, under 100 characters, descriptive and keyword-rich for Pinterest search/saves (place/topic + planning angle)",
  "pin_description": "string, 1-2 sentences, under 500 characters, written for Pinterest search with natural Florida + topic keywords"
}`;

  const user = `Category: ${category}
Topic: ${topic}
Working title idea: ${workingTitle}`;

  const { value, searchesUsed, sources } = await generateStructuredTextWithResearch(system, user, guideSchema, 6000, 12);
  console.log(`  Used ${searchesUsed} web search${searchesUsed === 1 ? '' : 'es'} while researching.`);
  const guide = validateGuide(value);
  guide.body_html = stripCitationTags(guide.body_html);
  guide.body_html = appendGuideSources(guide, sources);
  guide.body_html = convertAffiliateLinks(guide.body_html);
  guide.body_html = convertUndercoverTouristLinks(guide.body_html);
  const contextText = `${topic} ${workingTitle} ${guide.title}`;
  // Hotels.com lodging box first for stay-intent guides; UCT still covers tickets/packages.
  if (detectBoxVariant(contextText) === 'hotel' || /where to stay|port canaveral|cruise hotel/.test(contextText.toLowerCase())) {
    guide.body_html = appendHotelsComBox(guide.body_html, category, contextText);
  }
  guide.body_html = appendUndercoverTouristBox(guide.body_html, category, contextText);
  return guide;
}

async function postToFacebook({ fb_caption, slug, imageUrl, title = null, category = null }) {
  const articleUrl = `${SITE_URL}/article/${slug}`;
  // Evergreen guides go to the Disney tips Page when configured; always link
  // back to the Florida Buzz tip/guide URL.
  return postToRoutedFacebookPages(
    {
      kind: 'guide',
      is_evergreen: true,
      title,
      category,
      slug,
      fb_caption,
    },
    {
      message: toFacebookFeedCaption(fb_caption),
      link: articleUrl,
      imageUrl,
      dryRun: DRY_RUN,
      linkPlacement: 'caption',
      linkCommentKind: 'guide',
    }
  );
}

async function postToPinterest({ pin_title, pin_description, slug, imageUrl, category = null, title = null }) {
  const pin = normalizePinCopy({ pin_title, pin_description, category, title });
  if (DRY_RUN) {
    console.log(`  [dry-run] Would create Pin: "${pin.pin_title}"`);
    return true;
  }
  if (!process.env.PINTEREST_ACCESS_TOKEN || !process.env.PINTEREST_BOARD_ID) {
    console.log('  [skip] PINTEREST_ACCESS_TOKEN / PINTEREST_BOARD_ID not set — skipping Pinterest.');
    return false;
  }
  if (!imageUrl) {
    console.log('  [skip] No image available for this guide — Pinterest requires one, skipping.');
    return false;
  }

  const articleUrl = `${SITE_URL}/article/${slug}`;

  try {
    await createPin({
      imageUrl,
      title: pin.pin_title,
      description: pin.pin_description,
      link: articleUrl,
    });
    return true;
  } catch (err) {
    console.error(`  [error] Pinterest post failed: ${err.message}`);
    return false;
  }
}

async function attemptGuideFacebookPost({
  category,
  title,
  dek,
  fb_caption,
  slug,
  imageUrl,
  postsThisRun,
}) {
  const fbDecision = await decideFacebookDistribution(
    {
      category,
      title,
      dek,
      caption: fb_caption,
      slug,
      published_at: new Date().toISOString(),
      is_evergreen: true,
    },
    { client: supabase, postsThisRun }
  );
  const gate = await applyFacebookFeedDecision(supabase, slug, fbDecision, { dryRun: DRY_RUN });
  if (gate.action !== 'post') return { action: gate.action, postsThisRun };

  const fbOk = await postToFacebook({ fb_caption, slug, imageUrl, title, category });
  if (fbOk !== false) {
    await markFacebookFeedResolved(supabase, slug, { dryRun: DRY_RUN });
    return { action: 'posted', postsThisRun: postsThisRun + 1 };
  }
  return { action: 'failed', postsThisRun };
}

async function run() {
  console.log(`=== Daily evergreen guide generation — ${new Date().toISOString()} ===`);
  if (DRY_RUN) console.log('DRY RUN: nothing will be saved or posted.\n');

  const fbCadence = getFacebookCadenceConfig();
  let facebookPostsThisRun = 0;
  if (!DRY_RUN && supabase) {
    const dayCap = fbCadence.maxPostsPerDay > 0
      ? `${fbCadence.maxPostsPerDay}/day`
      : 'no daily cap (queue + spacing)';
    const runCap = fbCadence.maxPostsPerRun > 0
      ? `${fbCadence.maxPostsPerRun}/run`
      : 'no per-run cap';
    console.log(
      `Facebook: every article & guide posts; ${runCap}, `
      + `${dayCap}, ≥${fbCadence.minHoursBetweenPosts}h apart `
      + `(within-run FB delay ${fbCadence.postDelayMinutes}m). Extras stay queued.\n`
    );
    const queuedFb = await loadPendingFacebookFeedPosts(supabase, { limit: 5, dryRun: DRY_RUN });
    if (queuedFb.length) {
      console.log(`Facebook feed queue: ${queuedFb.length} item(s) waiting for spacing.`);
      for (const row of queuedFb) {
        const result = await attemptGuideFacebookPost({
          category: row.category,
          title: row.title,
          dek: row.dek,
          fb_caption: row.fb_caption,
          slug: row.slug,
          imageUrl: row.image_url,
          postsThisRun: facebookPostsThisRun,
        });
        facebookPostsThisRun = result.postsThisRun;
        if (result.action === 'posted' || result.action === 'deferred' || result.action === 'failed') break;
      }
    }
  }

  const category = FORCE_CATEGORY || pickWeightedCategory();
  console.log(FORCE_CATEGORY ? `Category forced for today: ${category}` : `Category for today: ${category}`);

  const existingGuides = await getExistingGuides();
  console.log(`Found ${existingGuides.length} existing guide(s) on record.`);

  console.log("Choosing today's topic...");
  let topicPick;
  if (FORCE_TOPIC && FORCE_TITLE) {
    console.log('  Topic forced via FORCE_TOPIC/FORCE_TITLE — skipping AI topic selection.');
    topicPick = { topic: FORCE_TOPIC, working_title: FORCE_TITLE };
  } else {
    try {
      topicPick = await pickTopic(category, existingGuides);
    } catch (err) {
      console.error(`[error] Topic selection failed: ${err.message}`);
      process.exit(1);
    }
  }
  console.log(`  Topic: ${topicPick.topic}`);
  console.log(`  Working title: ${topicPick.working_title}`);

  const byline = pickByline(category, `${topicPick.topic} ${topicPick.working_title}`);
  console.log(`Byline for today: ${byline}`);

  console.log('Researching and writing the guide (this can take a minute)...');
  let guide;
  try {
    guide = await researchAndWriteGuide({
      category,
      topic: topicPick.topic,
      workingTitle: topicPick.working_title,
    });
  } catch (err) {
    console.error(`[error] Guide writing failed: ${err.message}`);
    process.exit(1);
  }

  const relatedGuides = pickRelatedGuides(category, existingGuides);
  if (relatedGuides.length) {
    console.log(`  Linking to ${relatedGuides.length} related guide(s): ${relatedGuides.map((g) => g.slug).join(', ')}`);
    guide.body_html = `${guide.body_html}${buildRelatedGuidesHtml(relatedGuides)}`;
  } else {
    console.log('  No related guides yet to link to (this is expected early on).');
  }

  const slug = `${slugify(guide.title)}-${Date.now().toString(36)}`;

  console.log('Generating image...');
  const imageUrl = DRY_RUN ? null : await generateArticleImage({ title: guide.title, category, slug, dek: guide.dek, bodyHtml: guide.body_html });

  if (DRY_RUN) {
    console.log(`\n[dry-run] Title: ${guide.title}`);
    console.log(`[dry-run] Byline: ${byline}`);
    console.log(`[dry-run] Dek: ${guide.dek}`);
    console.log(`[dry-run] Body HTML:\n${guide.body_html}`);
    console.log(`[dry-run] FB caption: ${guide.fb_caption}`);
    console.log(`[dry-run] Pin title: ${guide.pin_title}`);
    console.log(`[dry-run] Pin description: ${guide.pin_description}`);
    console.log('\n=== Dry run complete — nothing saved ===');
    return;
  }

  if (!supabase) {
    console.error('[error] Supabase not configured — cannot save guide.');
    process.exit(1);
  }

  const { error } = await supabase.from('articles').insert({
    slug,
    title: guide.title,
    dek: guide.dek,
    body_html: guide.body_html,
    category,
    source_name: byline,
    source_url: SITE_URL,
    image_url: imageUrl,
    fb_caption: guide.fb_caption,
    is_evergreen: true,
  });

  if (error) {
    console.error(`[error] Could not save guide: ${error.message}`);
    process.exit(1);
  }
  console.log(`Saved guide: /article/${slug}`);
  await notifyIndexNow(`${SITE_URL}/article/${slug}`);

  // Same Facebook gate as automate.js: park/cruise only, spaced — never permanently dropped.
  await attemptGuideFacebookPost({
    category,
    title: guide.title,
    dek: guide.dek,
    fb_caption: guide.fb_caption,
    slug,
    imageUrl,
    postsThisRun: facebookPostsThisRun,
  });

  await postToPinterest({
    pin_title: guide.pin_title,
    pin_description: guide.pin_description,
    slug,
    imageUrl,
    category,
    title: guide.title,
  });

  // Instagram + Threads on every guide (Pinterest already posted above).
  await crossPostToOtherChannels({
    slug,
    title: guide.title,
    category,
    fbCaption: guide.fb_caption,
    imageUrl,
    dryRun: DRY_RUN,
    platforms: ['instagram', 'threads'],
  });

  console.log('\n=== Run complete ===');
}

if (require.main === module) {
  run().catch((err) => {
    console.error('Fatal error in guide generation run:', err);
    process.exit(1);
  });
}

module.exports = { run, pickTopic, researchAndWriteGuide, getExistingGuides, pickByline, GUIDE_BYLINE, decideFacebookDistribution };
