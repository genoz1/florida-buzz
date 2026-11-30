'use strict';

/**
 * Shared Pinterest eligibility for Disney World Tips Daily.
 *
 * Eligible: useful Walt Disney World planning content (parks, rides, dining,
 * resorts, tickets, budgeting, packing, transportation, seasonal planning,
 * Disney Springs).
 *
 * Excluded: general Florida news, city roundups, beaches, space, Universal,
 * SeaWorld, Disney cruises, Disneyland, generic brand/newsletter promos.
 * Category "theme-parks" or kind "guide" alone is NOT enough.
 */

const EXCLUDE_RE =
  /\b(universal(?:\s+orlando|\s+studios)?|epic universe|islands of adventure|seaworld|busch gardens|legoland|disney\s*land|disneyland|anaheim|disney\s+cruise(?:s| line)?|disney cruise line|\bdcl\b|disney wish|disney treasure|disney destiny|disney wonder|port canaveral cruise|kennedy space|space coast|\bnasa\b|spacex|beaches?|siesta key|clearwater beach|miami beach|key west|city roundup|newsletter signup|follow florida buzz|new here\?)\b/i;

const WDW_SIGNAL_RE =
  /\b(disney\s*world|walt disney world|wdw|magic kingdom|epcot|hollywood(?:\s+hollywood)?(?:\s+studios)?|hollywood hollywood studios|animal kingdom|disney springs|lightning lane|genie\+|genie plus|park hopper|rope drop|disney resort|disney hotel|disney ticket|disney tickets|annual pass|disney dining|mobile order|disney packing|disney packing list|disney on a budget|skyliners?|monorail|disney transportation|very merry|mnsshp|festival of the arts|flower and garden|food and wine|epcot festival|hollywood after hours)\b/i;

const PLANNING_TOPIC_RE =
  /\b(tip|tips|trick|tricks|guide|how[\s-]?to|plan|planning|itinerary|strategy|strategies|checklist|packing|budget|ticket|tickets|resort|hotel|dining|restaurant|snack|ride|rides|attraction|wait time|rope drop|lightning lane|transport|transportation|seasonal|with kids|family)\b/i;

function contentHaystack(content = {}) {
  return [
    content.slug,
    content.title,
    content.dek,
    content.category,
    content.fb_caption,
    content.pin_title,
    content.pin_description,
    content.caption,
    content.topic,
    content.kind,
    content.contentKind,
    content.path,
    content.message,
  ].filter(Boolean).join(' ');
}

function isExplicitPromoKind(content = {}) {
  const kind = String(content.kind || content.contentKind || '').toLowerCase();
  if (['brand', 'newsletter', 'promo', 'engagement', 'city_roundup', 'city-roundup'].includes(kind)) {
    return true;
  }
  if (content.pageTarget === 'main' && kind === 'promo') return true;
  const topic = String(content.topic || '').toLowerCase();
  if (topic === 'brand' || topic === 'newsletter') return true;
  return false;
}

function isCityRoundup(content = {}) {
  const kind = String(content.kind || content.contentKind || '').toLowerCase();
  if (kind === 'city_roundup' || kind === 'city-roundup') return true;
  if (String(content.category || '').toLowerCase() === 'events' && /\b(city|orlando|tampa|miami)\b/i.test(contentHaystack(content))) {
    // City roundup posts use category events; require city-roundup signal.
    return /\b(city roundup|this week in|weekend in)\b/i.test(contentHaystack(content));
  }
  return false;
}

/**
 * Site tool promos that are Walt Disney World planning utilities.
 */
function isWdwSiteTool(content = {}) {
  const topic = String(content.topic || '').toLowerCase();
  const path = String(content.path || '').toLowerCase();
  if (topic === 'wait-times' || path === '/wait-times') return true;
  if (topic === 'dining' || path === '/dining') return true;
  return false;
}

/**
 * @returns {{ ok: boolean, reason: string, detail?: string }}
 */
function evaluatePinterestEligibility(content = {}) {
  if (isExplicitPromoKind(content) && !isWdwSiteTool(content)) {
    return { ok: false, reason: 'promo_excluded', detail: 'Brand/newsletter/engagement promos are not pinned.' };
  }
  if (isCityRoundup(content)) {
    return { ok: false, reason: 'city_roundup_excluded', detail: 'City roundups are not pinned.' };
  }

  const hay = contentHaystack(content);
  if (!hay.trim()) {
    return { ok: false, reason: 'empty_content', detail: 'No title/slug/category to evaluate.' };
  }

  if (EXCLUDE_RE.test(hay)) {
    return { ok: false, reason: 'topic_excluded', detail: 'Matches an excluded topic (Universal, SeaWorld, cruise, Disneyland, beaches, space, etc.).' };
  }

  if (isWdwSiteTool(content)) {
    return { ok: true, reason: 'wdw_site_tool' };
  }

  // Category alone (theme-parks / guide) is insufficient — need a WDW signal.
  if (!WDW_SIGNAL_RE.test(hay)) {
    return { ok: false, reason: 'missing_wdw_signal', detail: 'No Walt Disney World planning signal in title/body.' };
  }

  if (!PLANNING_TOPIC_RE.test(hay) && !/\b(disney springs)\b/i.test(hay)) {
    // News-only WDW headlines without planning angle still skip.
    const isEvergreen = content.isEvergreen === true || content.is_evergreen === true;
    if (!isEvergreen) {
      return { ok: false, reason: 'not_planning_content', detail: 'WDW mention without planning/tip/guide angle.' };
    }
  }

  return { ok: true, reason: 'wdw_planning' };
}

function isPinterestEligible(content = {}) {
  return evaluatePinterestEligibility(content).ok;
}

module.exports = {
  EXCLUDE_RE,
  WDW_SIGNAL_RE,
  PLANNING_TOPIC_RE,
  contentHaystack,
  evaluatePinterestEligibility,
  isPinterestEligible,
  isWdwSiteTool,
};
