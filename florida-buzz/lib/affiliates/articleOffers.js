'use strict';

const { getActiveOffers } = require('./index');
const { selectArticlePlanningOffers } = require('../articlePresentation');

// Use the editorial title/dek, never the generic booking copy already in a body.
function articleBookingContext(article = {}) {
  const text = `${article.title || ''} ${article.dek || ''}`;
  const isCruise = article.category === 'cruises' || /\bdisney cruise|\bcruise line\b/i.test(text);
  if (isCruise) return { tickets: false, hotelDest: /port canaveral/i.test(text) ? 'port-canaveral' : null };
  const disney = /walt disney world|magic kingdom|epcot|hollywood studios|animal kingdom|lightning lane|\bwdw\b/i.test(text)
    || (/\bdisney\b/i.test(text) && !/disneyland/i.test(text));
  const universal = /universal|epic universe|islands of adventure|volcano bay/i.test(text);
  const seaWorld = /seaworld|sea world/i.test(text);
  const legoland = /legoland/i.test(text);
  const matches = [disney, universal, seaWorld, legoland].filter(Boolean).length;
  if (matches === 1) {
    if (disney) return { tickets: true, ticketDest: 'disney-world', hotelDest: 'disney', label: 'Disney World' };
    if (universal) return { tickets: true, ticketDest: /epic universe/i.test(text) ? 'epic-universe' : 'universal-orlando', hotelDest: 'universal', label: 'Universal Orlando' };
    if (seaWorld) return { tickets: true, ticketDest: 'seaworld', hotelDest: null, label: 'SeaWorld Orlando' };
    if (legoland) return { tickets: true, ticketDest: 'legoland', hotelDest: null, label: 'LEGOLAND Florida' };
  }
  // Avoid advertising Florida park tickets on Disneyland/other non-Florida stories.
  if (/disneyland|california|tokyo|paris|hong kong|shanghai/i.test(text) && !matches) return { tickets: false, hotelDest: null };
  return { tickets: true, ticketDest: 'theme-parks', hotelDest: /orlando/i.test(text) ? 'orlando' : null, label: 'Florida theme parks' };
}

function getArticleBookingOffers(article = {}, env = process.env) {
  if (!['theme-parks', 'cruises', 'travel-deals'].includes(article.category)) return [];
  const context = articleBookingContext(article);
  const all = getActiveOffers(env, { placement: 'article', limit: 5, dest: context.hotelDest, ticketDest: context.ticketDest });
  const applicable = all.filter(offer => context.tickets || offer.id !== 'undercover-tourist');
  const selected = selectArticlePlanningOffers(article, applicable);
  return selected.map(offer => {
    if (offer.id === 'undercover-tourist') return {
      ...offer, destination: context.ticketDest,
      headline: context.ticketDest === 'theme-parks' ? 'Planning your park days?' : `Planning a ${context.label} trip?`,
      blurb: 'Check current ticket options and prices for your dates before you book.',
      cta: `Check ${context.ticketDest === 'theme-parks' ? 'park' : context.label} ticket prices →`,
    };
    if (offer.id === 'hotels-com') {
      const places = { disney: 'Disney World', universal: 'Universal Orlando', 'port-canaveral': 'Port Canaveral', orlando: 'Orlando' };
      const place = places[context.hotelDest];
      return { ...offer, destination: context.hotelDest || 'hotels',
        headline: place ? `Staying near ${place}?` : 'Find a place to stay',
        blurb: place ? `Browse hotel options near ${place} and compare rates for your dates.` : 'Compare hotel options and current rates for your trip.',
        cta: place ? `Find hotels near ${place} →` : 'Compare hotels on Hotels.com →',
      };
    }
    return offer;
  });
}

// Insert only after a complete top-level paragraph; never split a list/table.
function splitBookingSection(html, offer) {
  const input = String(html || '');
  const plain = input.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!offer || plain.split(/\s+/).length < 450) return null;
  const isHotel = offer.id === 'hotels-com';
  const relevant = isHotel ? /hotel|resort|lodging|where to stay|accommodat/i : /ticket|admission|booking|book|package|price|cost|budget/i;
  const tags = /<!--[\s\S]*?-->|<\/?([a-z][a-z0-9:-]*)\b[^>]*>/gi;
  const voidTag = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
  const stack = [];
  let headingStart = -1, sectionMatches = false, match;
  while ((match = tags.exec(input))) {
    if (!match[1]) continue;
    const tag = match[1].toLowerCase();
    const closing = /^<\//.test(match[0]);
    if (!closing && !stack.length && /^h[23]$/.test(tag)) headingStart = match.index;
    if (closing) {
      if (stack.pop() !== tag) return null;
      if (!stack.length && /^h[23]$/.test(tag)) sectionMatches = relevant.test(input.slice(headingStart, tags.lastIndex).replace(/<[^>]*>/g, ' '));
      if (!stack.length && tag === 'p' && sectionMatches) {
        const before = input.slice(0, tags.lastIndex), after = input.slice(tags.lastIndex);
        const count = value => value.replace(/<[^>]*>/g, ' ').trim().split(/\s+/).length;
        if (count(before) >= 100 && count(after) >= 100) return { before, after };
      }
    } else if (!voidTag.test(tag) && !/\/\s*>$/.test(match[0])) stack.push(tag);
  }
  return null;
}

function articleBookingLayout(article, offers = []) {
  const html = String(article.body_html || '');
  if (article.is_evergreen || article.is_review) {
    // Prefer the card that has a relevant section in this guide.
    for (const offer of offers) {
      const split = splitBookingSection(html, offer);
      if (split) return { ...split, inlineOffers: [offer], endOffers: offers.filter(row => row !== offer) };
    }
  }
  return { before: html, after: '', inlineOffers: [], endOffers: offers };
}

module.exports = { articleBookingContext, getArticleBookingOffers, splitBookingSection, articleBookingLayout };
