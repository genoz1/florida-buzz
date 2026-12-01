const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { firstCommentMessage } = require('../lib/facebook');
const {
  normalizePinCopy,
  toFacebookFeedCaption,
  toInstagramCaption,
  toThreadsPost,
} = require('../lib/socialCopy');
const { parseBuzzFacebookSlots } = require('../lib/scheduleConfig');

test('Facebook first-comment messages differ for articles, guides, and Buzz Board', () => {
  assert.equal(
    firstCommentMessage('https://thefloridabuzz.com/go/s/fb/example', 'article'),
    'Click here for the full story:\nhttps://thefloridabuzz.com/go/s/fb/example'
  );
  assert.equal(
    firstCommentMessage('https://thefloridabuzz.com/go/s/fb/guide', 'guide'),
    'Click here for the full tip:\nhttps://thefloridabuzz.com/go/s/fb/guide'
  );
  assert.match(
    firstCommentMessage('https://thefloridabuzz.com/go/buzz/sample', 'buzz_board'),
    /Buzz Board/
  );
  assert.match(
    firstCommentMessage('https://thefloridabuzz.com/go/buzz/sample', 'buzz_board'),
    /go\/buzz\/sample/
  );
});

test('article Facebook captions strip Full story suffix and do not invent park-day CTAs', () => {
  const withLegacySuffix = toFacebookFeedCaption(
    'Disney just changed something about Lightning Lane pricing this week. ⚡ Full story ↓'
  );
  assert.match(withLegacySuffix, /Lightning Lane/);
  assert.doesNotMatch(withLegacySuffix, /Full story/i);
  assert.doesNotMatch(withLegacySuffix, /https?:\/\//);
  // Never append generic CTAs that mismatch the story (Independence Day → park day).
  assert.doesNotMatch(withLegacySuffix, /park day|tell us below|yes or no/i);

  const alreadyHasCta = toFacebookFeedCaption(
    'Universal quietly adjusted park hours for a busy weekend — would you change your plan?'
  );
  assert.equal(
    alreadyHasCta,
    'Universal quietly adjusted park hours for a busy weekend — would you change your plan?'
  );

  const seasonal = toFacebookFeedCaption(
    'Walt Disney World gave an official Independence Day salute to the bald eagle 🦅 Full story ↓'
  );
  assert.match(seasonal, /Independence Day/);
  assert.doesNotMatch(seasonal, /park day|tell us below/i);
});

test('Instagram previews include a Click here CTA without a generic comment prompt', () => {
  const articleUrl = 'https://thefloridabuzz.com/go/s/ig/lightning-lane';
  const caption = toInstagramCaption(
    'Disney just changed something about Lightning Lane pricing this week. Full story ↓',
    'theme-parks',
    articleUrl
  );
  assert.doesNotMatch(caption, /What would you do\? Comment below/i);
  assert.match(caption, /Click here for the full story:\nhttps:\/\/thefloridabuzz\.com\/go\/s\/ig\/lightning-lane/);
  assert.doesNotMatch(caption, /link in bio/i);
  assert.match(caption, /#DisneyWorld/);
  assert.match(caption, /#FloridaBuzz/);
  assert.equal((caption.match(/#/g) || []).length, 4);
  assert.doesNotMatch(caption, /Full story ↓/);

  const withoutUrl = toInstagramCaption(
    'Disney just changed something about Lightning Lane pricing this week.',
    'theme-parks'
  );
  assert.match(withoutUrl, /link in bio/i);
});

test('Threads posts lead with conversation and a Click here CTA', () => {
  const text = toThreadsPost(
    'Disney just changed something about Lightning Lane pricing this week. Full story ↓',
    'https://thefloridabuzz.com/go/s/th/lightning-lane'
  );
  const linkIndex = text.indexOf('https://thefloridabuzz.com/go/s/th/lightning-lane');
  assert.ok(linkIndex > 0);
  assert.ok(text.indexOf('Lightning Lane') < linkIndex);
  assert.doesNotMatch(text, /Agree or push back/i);
  assert.match(text, /Click here for the full story:\nhttps:\/\/thefloridabuzz\.com\/go\/s\/th/);
});

test('Pinterest pin copy gains search context when the AI title is weak', () => {
  const weak = normalizePinCopy({
    pin_title: 'New pricing details travelers should know',
    pin_description: 'Useful update for anyone watching the numbers.',
    category: 'theme-parks',
  });
  assert.match(weak.pin_title, /Florida Theme Parks/);
  assert.match(weak.pin_description, /Florida/);
  assert.ok(weak.pin_title.length <= 100);
  assert.ok(weak.pin_description.length <= 500);

  const strong = normalizePinCopy({
    pin_title: 'Magic Kingdom Lightning Lane price change — Florida planning tip',
    pin_description: 'What Florida Disney visitors should know when planning a park day.',
    category: 'theme-parks',
  });
  assert.equal(
    strong.pin_title,
    'Magic Kingdom Lightning Lane price change — Florida planning tip'
  );
});

test('Buzz Board Facebook cadence env knob selects a subset of slots', () => {
  assert.deepEqual(
    parseBuzzFacebookSlots(undefined).map((slot) => slot.slot),
    ['morning', 'afternoon', 'evening']
  );
  assert.deepEqual(
    parseBuzzFacebookSlots('morning,evening').map((slot) => slot.slot),
    ['morning', 'evening']
  );
  assert.deepEqual(
    parseBuzzFacebookSlots('nope').map((slot) => slot.slot),
    ['morning', 'afternoon', 'evening']
  );
});

test('article automation posts Facebook with caption link placement', () => {
  const automate = fs.readFileSync(path.join(__dirname, '../scripts/automate.js'), 'utf8');
  assert.match(automate, /linkPlacement:\s*'caption'/);
  assert.doesNotMatch(automate, /linkPlacement:\s*'first_comment'/);
  assert.match(automate, /linkCommentKind:\s*'article'/);
  assert.match(automate, /toFacebookFeedCaption\(fb_caption\)/);
  assert.match(automate, /toInstagramCaption\(/);
  assert.match(automate, /article\/\$\{slug\}/);
  assert.match(automate, /normalizePinCopy/);

  const drain = fs.readFileSync(path.join(__dirname, '../scripts/facebook-feed-drain.js'), 'utf8');
  assert.match(drain, /linkPlacement:\s*'caption'/);
  assert.doesNotMatch(drain, /linkPlacement:\s*'first_comment'/);

  const guide = fs.readFileSync(path.join(__dirname, '../scripts/generate-guide.js'), 'utf8');
  assert.match(guide, /linkPlacement:\s*'caption'/);

  const parkReel = fs.readFileSync(path.join(__dirname, '../lib/facebookParkReel.js'), 'utf8');
  assert.match(parkReel, /linkPlacement:\s*'caption'/);
});

test('engagement posts append a site URL in the caption', () => {
  const engagement = fs.readFileSync(path.join(__dirname, '../scripts/engagement-post.js'), 'utf8');
  assert.match(engagement, /More Florida news:/);
  assert.match(engagement, /linkPlacement:\s*'caption'/);
  assert.match(engagement, /strong first-line hook/);
  assert.match(engagement, /never engagement-bait/);
});
