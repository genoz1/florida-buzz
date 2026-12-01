const { compactSocialPreview } = require('./socialPreview');

// Platform-specific caption shaping for article / guide social posts.
// Keeps feed units conversation-native; off-site URLs stay secondary.

const STORY_SUFFIX_RE = /\s*Full (?:story|guide|review)\s*(?:↓|⬇️)?\s*$/i;
const LINK_IN_BIO_RE = /\s*Full story\s*[—-]\s*link in bio\s*$/i;
const COMMENT_CTA_RE =
  /\b(what (?:do|would) you (?:think|do|pick|change)|tell us|drop your|comment|agree or|would you|thoughts\??)\b/i;

const INSTAGRAM_HASHTAGS_BY_CATEGORY = {
  'theme-parks': '#DisneyWorld #UniversalOrlando #FloridaTravel #FloridaBuzz',
  space: '#KennedySpaceCenter #SpaceCoast #FloridaTravel #FloridaBuzz',
  beaches: '#FloridaBeaches #VisitFlorida #FloridaTravel #FloridaBuzz',
  'florida-living': '#FloridaLife #VisitFlorida #FloridaTravel #FloridaBuzz',
  wildlife: '#FloridaWildlife #VisitFlorida #FloridaTravel #FloridaBuzz',
  cruises: '#FloridaCruises #PortCanaveral #CruiseLife #FloridaBuzz',
  food: '#FloridaEats #FloridaFood #FloridaTravel #FloridaBuzz',
  events: '#FloridaEvents #VisitFlorida #FloridaTravel #FloridaBuzz',
  'travel-deals': '#FloridaTravel #TravelDeals #VisitFlorida #FloridaBuzz',
};

function stripStorySuffix(text) {
  return String(text || '')
    .replace(LINK_IN_BIO_RE, '')
    .replace(STORY_SUFFIX_RE, '')
    .trim();
}

/**
 * Facebook keeps a specific preview from the writer, without adding a generic
 * engagement question. The publisher preserves the article link separately.
 */
function toFacebookFeedCaption(fbCaption) {
  return compactSocialPreview(stripStorySuffix(fbCaption));
}

function instagramHashtagsForCategory(category) {
  return (
    INSTAGRAM_HASHTAGS_BY_CATEGORY[category] ||
    '#FloridaTravel #VisitFlorida #FloridaLife #FloridaBuzz'
  );
}

/**
 * Instagram: concise preview, then a short "Click here" + vanity story URL
 * (IG usually does not make caption links clickable; short URL is still copyable),
 * then a short hashtag set. Never ship "link in bio" alone when we have an article URL.
 */
function toInstagramCaption(fbCaption, category = null, articleUrl = null) {
  const { clickHereStoryLine } = require('./socialTracking');
  const core = compactSocialPreview(stripStorySuffix(fbCaption));
  if (!core) return core;
  const hashtags = instagramHashtagsForCategory(category);
  const withCta = core;
  const url = String(articleUrl || '').trim();
  const linkBlock = url
    ? (url.includes(core) || withCta.includes(url) ? null : clickHereStoryLine(url, { kind: 'story' }))
    : 'Full story — link in bio';
  return linkBlock ? `${withCta}\n\n${linkBlock}\n\n${hashtags}` : `${withCta}\n\n${hashtags}`;
}

/**
 * Threads: a short preview followed by a clear "Click here" route to the story.
 */
function toThreadsPost(fbCaption, articleUrl) {
  const { clickHereStoryLine } = require('./socialTracking');
  const core = compactSocialPreview(stripStorySuffix(fbCaption));
  const prompt = core || 'Read the full story.';
  return articleUrl ? `${prompt}\n\n${clickHereStoryLine(articleUrl, { kind: 'story' })}` : prompt;
}

/**
 * Light Pinterest SEO cleanup. disneyTipsMode (Disney World Tips Daily) keeps
 * titles tippy / planning-focused instead of generic Florida travel suffixes.
 */
function normalizePinCopy({
  pin_title,
  pin_description,
  category = null,
  title = null,
  disneyTipsMode = false,
} = {}) {
  let pinTitle = String(pin_title || '').trim();
  let pinDescription = compactSocialPreview(String(pin_description || '').trim());

  if (!pinTitle && title) pinTitle = String(title).trim().slice(0, 100);

  if (disneyTipsMode) {
    if (pinTitle && !/disney|magic kingdom|epcot|hollywood|animal kingdom|wdw|orlando/i.test(pinTitle)) {
      const next = `${pinTitle} | Disney World Tip`;
      if (next.length <= 100) pinTitle = next;
    }
    if (pinDescription && !/disney|plan|trip|park|tip|rope drop|lightning|resort|dining/i.test(pinDescription)) {
      pinDescription = `${pinDescription} Useful Disney World planning tip from The Florida Buzz.`.trim();
    }
    if (pinDescription && !/florida buzz|thefloridabuzz\.com/i.test(pinDescription)) {
      pinDescription = `${pinDescription} Full tip on TheFloridaBuzz.com.`.trim();
    }
  } else {
    if (pinTitle && !/florida|disney|universal|orlando|cruise|beach|miami|tampa|key west/i.test(pinTitle)) {
      const suffix =
        category === 'cruises'
          ? ' | Florida Cruise Tips'
          : category === 'beaches'
            ? ' | Florida Beaches'
            : category === 'theme-parks'
              ? ' | Florida Theme Parks'
              : ' | Florida Travel';
      const next = `${pinTitle}${suffix}`;
      if (next.length <= 100) pinTitle = next;
    }

    if (pinDescription && !/florida|plan|trip|visit|park|beach|cruise/i.test(pinDescription)) {
      pinDescription = `${pinDescription} Useful for planning a Florida trip.`.trim();
    }
  }

  if (pinDescription.length > 500) pinDescription = pinDescription.slice(0, 497).trimEnd() + '...';
  if (pinTitle.length > 100) pinTitle = pinTitle.slice(0, 97).trimEnd() + '...';

  return { pin_title: pinTitle, pin_description: pinDescription };
}

module.exports = {
  COMMENT_CTA_RE,
  INSTAGRAM_HASHTAGS_BY_CATEGORY,
  instagramHashtagsForCategory,
  normalizePinCopy,
  stripStorySuffix,
  toFacebookFeedCaption,
  toInstagramCaption,
  toThreadsPost,
};
