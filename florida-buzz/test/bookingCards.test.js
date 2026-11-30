'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ejs = require('ejs');
const { getArticleBookingOffers, articleBookingLayout, splitBookingSection } = require('../lib/affiliates/articleOffers');
const { getActiveOffers } = require('../lib/affiliates');
const { prepareArticleForDisplay } = require('../lib/articlePresentation');
const env = { SITE_URL: 'https://thefloridabuzz.com', UNDERCOVER_TOURIST_URL: 'https://example.com/old-disney-link' };
const story = (title, extra = {}) => ({ title, category: 'theme-parks', is_evergreen: true, ...extra });
const tickets = article => getArticleBookingOffers(article, env).find(o => o.id === 'undercover-tourist');

test('booking destinations follow Disney, Universal, Epic, and mixed park stories, preserving CJ attribution', () => {
  for (const [title, destination] of [['EPCOT ticket planning', '/orlando/walt-disney-world-resort/'], ['Universal hotel package', '/orlando/universal-orlando-resort/'], ['Epic Universe tickets', '/epic-universe/'], ['Disney World vs Universal tickets', '/theme-parks/']]) {
    const offer = tickets(story(title));
    const url = new URL(offer.url);
    assert.equal(url.pathname, '/click-101851476-15733832');
    assert.equal(new URL(url.searchParams.get('url')).pathname, destination);
    assert.notEqual(offer.url, env.UNDERCOVER_TOURIST_URL);
  }
  assert.match(tickets(story('Universal hotel package')).cta, /Universal Orlando/);
  assert.match(getArticleBookingOffers(story('Universal hotel package'), env)[0].url, /go\/hotels\/universal/);
});

test('the broad homepage ticket offer opens the full theme park selection', () => {
  const offer = getActiveOffers({}, { placement: 'home' }).find(row => row.id === 'undercover-tourist');
  assert.equal(new URL(new URL(offer.url).searchParams.get('url')).pathname, '/theme-parks/');
});

test('cruise and Disneyland stories do not acquire Disney World ticket ads; unrelated categories stay clear', () => {
  for (const article of [story('Disney Cruise Line sailing', { category: 'cruises' }), story('Disneyland California tickets')]) {
    assert.equal(tickets(article), undefined);
  }
  for (const category of ['wildlife', 'space', 'beaches', 'food']) assert.deepEqual(getArticleBookingOffers(story('A Florida update', { category }), env), []);
});

const prose = label => '<p>' + (label + ' with practical trip planning details. ').repeat(24) + '</p>';
const guideHtml = prose('Introduction') + '<h3>Ticket choices and booking</h3>' + prose('Ticket comparison') + '<h3>Plan the rest of your visit</h3>' + prose('More information');

test('a long guide gets one contextual card and a different end card without editing article text', () => {
  const article = story('Universal ticket planning', { body_html: guideHtml });
  const offers = getArticleBookingOffers(article, {});
  const layout = articleBookingLayout(article, offers);
  assert.equal(layout.inlineOffers.length, 1);
  assert.equal(layout.inlineOffers[0].id, 'undercover-tourist');
  assert.equal(layout.endOffers.length, 1);
  assert.equal(layout.endOffers[0].id, 'hotels-com');
  assert.equal(layout.before + layout.after, guideHtml);
  assert.ok(layout.before.endsWith('</p>'));
});

test('short news and nested lists/tables are not split by a booking card', () => {
  const article = story('Universal update', { body_html: guideHtml, is_evergreen: false });
  const layout = articleBookingLayout(article, getArticleBookingOffers(article, {}));
  assert.deepEqual(layout.inlineOffers, []);
  assert.equal(layout.before, guideHtml);
  const nested = prose('Introduction') + '<h3>Ticket prices</h3><table><tr><td>' + prose('Inside table') + '</td></tr></table>';
  assert.equal(splitBookingSection(nested, { id: 'undercover-tourist' }), null);
  assert.equal(splitBookingSection('<p>Short guide.</p>', { id: 'undercover-tourist' }), null);
});

test('rendered cards disclose the relationship, identify the partner, and retain safe tracked links', () => {
  const offers = getArticleBookingOffers(story('Universal ticket planning'), {});
  const file = path.join(__dirname, '../views/partials/planning-offers.ejs');
  const html = ejs.render(fs.readFileSync(file, 'utf8'), { planningOffers: offers, planningOffersVariant: 'inline', planningOffersPlacement: 'article-end' });
  assert.match(html, /Affiliate link/);
  assert.match(html, /commission at no extra cost/);
  assert.match(html, /data-affiliate-placement="article-end"/);
  assert.match(html, /data-affiliate-destination="universal-orlando"/);
  assert.match(html, /rel="nofollow sponsored noopener"/);
  assert.doesNotMatch(html, /src="https?:|iframe|Disney World/);
  assert.match(html, /Undercover Tourist/);
  assert.match(html, /Hotels.com/);
});

test('legacy inline ticket boxes are removed before new cards are placed', () => {
  const legacy = '<div class="shop-box"><div class="shop-box-text">Planning Your Trip — Undercover Tourist</div><a class="shop-box-cta" href="https://www.jdoqocy.com/click-123">Compare</a></div>';
  const article = prepareArticleForDisplay(story('Universal planning', { body_html: guideHtml + legacy }));
  assert.doesNotMatch(article.body_html, /shop-box/);
});

test('article rendering retains all guide text and shows each partner once in the chosen position', () => {
  const article = story('Universal ticket planning', { body_html: guideHtml, slug: 'universal-guide', published_at: '2026-11-30T12:00:00Z', source_name: 'Gene Zentko', image_url: '/placeholder.svg' });
  const offers = getArticleBookingOffers(article, {});
  const views = path.join(__dirname, '../views');
  const html = ejs.render(fs.readFileSync(path.join(views, 'article.ejs'), 'utf8'), {
    article, bookingLayout: articleBookingLayout(article, offers), planningOffers: offers, related: [],
    categoryLabels: { 'theme-parks': 'Theme Parks' }, placeholderImg: () => '/placeholder.svg',
  }, { filename: path.join(views, 'article.ejs'), includer(originalPath) {
    return { template: originalPath === 'partials/planning-offers' ? fs.readFileSync(path.join(views, 'partials/planning-offers.ejs'), 'utf8') : '' };
  } });
  assert.equal((html.match(/data-affiliate-partner="undercover-tourist"/g) || []).length, 1);
  assert.equal((html.match(/data-affiliate-partner="hotels-com"/g) || []).length, 1);
  assert.ok(html.indexOf('Ticket comparison') < html.indexOf('data-affiliate-placement="article-inline"'));
  assert.ok(html.indexOf('data-affiliate-placement="article-inline"') < html.indexOf('Plan the rest of your visit'));
  assert.equal((html.match(/More information with practical/g) || []).length, 24);
});

test('partner measurement counts primary/keyboard and middle clicks once, without intercepting navigation or sending URLs', () => {
  const handlers = {}, calls = [];
  const anchor = { dataset: { affiliatePartner: 'undercover-tourist', affiliatePlacement: 'article-inline', affiliateDestination: 'universal-orlando' } };
  const window = { gtag: (...args) => calls.push(args), location: { pathname: '/article/universal-guide', search: '?email=private@example.com' } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/affiliate-clicks.js'), 'utf8'), { window, document: { addEventListener: (event, fn) => { handlers[event] = fn; } } });
  const event = (type, button) => ({ type, button, target: { closest: () => anchor }, preventDefault() { throw Error('Must not intercept clicks'); } });
  handlers.click(event('click', 0));
  handlers.auxclick(event('auxclick', 1));
  handlers.click(event('click', 1));
  handlers.auxclick(event('auxclick', 2));
  assert.equal(calls.length, 2);
  assert.equal(calls[0][1], 'affiliate_click');
  assert.equal(calls[0][2].partner, 'undercover-tourist');
  assert.equal(calls[0][2].placement, 'article-inline');
  assert.equal(calls[0][2].content_id, 'universal-guide');
  assert.doesNotMatch(JSON.stringify(calls), /private@example.com|http/);
  window.gtag = undefined;
  assert.doesNotThrow(() => handlers.click(event('click', 0)));
});
