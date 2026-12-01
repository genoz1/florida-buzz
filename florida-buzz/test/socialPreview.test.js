'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compactSocialPreview } = require('../lib/socialPreview');
const { toFacebookFeedCaption, toInstagramCaption, toThreadsPost, normalizePinCopy } = require('../lib/socialCopy');
const { socialCopy } = require('../lib/reels/editorial');
const { postToFacebookPage } = require('../lib/facebook');
const { tipCaption } = require('../scripts/facebook-tips-boost');
const long = 'Planning an EPCOT food day? Our guide compares the options before you book. First, book at 7 a.m. Then choose the dining package. The complete budget is $150. Here are every restaurant and every exception.';
const url = 'https://thefloridabuzz.com/article/epcot-dining-guide';

test('all article caption formatters leave the full breakdown on the website', () => {
  const messages = [toFacebookFeedCaption(long), toInstagramCaption(long, 'food', url), toThreadsPost(long, url),
    normalizePinCopy({ pin_title: 'EPCOT dining guide', pin_description: long }).pin_description];
  for (const message of messages) {
    assert.match(message, /Planning an EPCOT food day/);
    assert.doesNotMatch(message, /7 a\.m\.|dining package|\$150|every exception/);
  }
  assert.match(messages[1], /Click here for the full story:\nhttps:/);
  assert.match(messages[2], /Click here for the full story:\nhttps:/);
});

test('reused captions do not reproduce a whole checklist or use the full dek as fallback', () => {
  const message = compactSocialPreview('Disney World packing needs a little planning.\n1. Bring a battery pack.\n2. Pack a poncho.\n3. Use a cooling towel.');
  assert.match(message, /packing/);
  assert.doesNotMatch(message, /battery|poncho|towel/);
  const caption = tipCaption({ title: 'Disney World packing guide', dek: 'Bring a battery pack, poncho, cooling towel and spare socks.' });
  assert.match(caption, /Disney World packing guide/);
  assert.doesNotMatch(caption, /battery pack|poncho|spare socks/);
});

test('long single sentences are bounded without inventing a teaser claim', () => {
  const original = 'EPCOT ' + 'planning '.repeat(70);
  const short = compactSocialPreview(original);
  assert.equal(short.split(/\s+/).length, 45);
  assert.ok(short.endsWith('…'));
  assert.doesNotMatch(short, /secret|shocking|won.t believe/);
  assert.equal(compactSocialPreview('A short factual update.'), 'A short factual update.');
});

test('essential warnings are never cut to manufacture curiosity', () => {
  const warning = 'A park update. More information follows. Evacuate the area immediately. Use the signed exit.';
  assert.equal(compactSocialPreview(warning), warning);
});

test('Reel copy keeps its exact guide link and AI disclosure after shortening', () => {
  const copy = socialCopy({ hook: 'EPCOT dining planning', social: { facebook: long, instagram: long, pinterest: long, threads: long } }, { title: 'EPCOT dining planning', url });
  for (const text of [copy.facebook, copy.instagram, copy.pinterest.description, copy.threads]) {
    assert.doesNotMatch(text, /\$150|every exception/);
    assert.match(text, /AI-generated illustrative footage/);
  }
  assert.match(copy.facebook, /Full guide: https:\/\/thefloridabuzz\.com\/article\/epcot-dining-guide/);
  assert.equal(copy.pinterest.link, url);
});

test('direct and queued Facebook article posts use a bounded preview and retain tracked CTA', async t => {
  let caption;
  t.mock.method(global, 'fetch', async (_url, options) => {
    caption = JSON.parse(options.body).caption;
    return { ok: true, json: async () => ({ id: 'p', post_id: 'p' }) };
  });
  await postToFacebookPage({ message: long + '\n\nFull guide: ' + url + '\nAI-generated illustrative footage.',
    link: url, imageUrl: 'https://example.com/image.jpg', pageId: 'tips', accessToken: 'test', pageKey: 'tips' });
  assert.doesNotMatch(caption, /7 a\.m\.|\$150|every exception/);
  assert.match(caption, /AI-generated illustrative footage/);
  // Short vanity URL in the caption; GA4 tags are applied on /go/s redirect.
  assert.match(caption, /\/go\/s\/fbt\/epcot-dining-guide/);
  assert.match(caption, /Click here for the full tip:|Full guide:/i);
});

test('automatic park Reel narration uses a preview instead of reading the full synopsis', () => {
  const { spokenScriptFromArticle } = require('../lib/facebookParkReel');
  const spoken = spokenScriptFromArticle({ title: 'EPCOT dining planning', fb_caption: long,
    dek: 'Full answer: book at 7 a.m., choose the package, spend $150 and check every exception.' });
  assert.match(spoken, /EPCOT dining planning/);
  assert.doesNotMatch(spoken, /7 a\.m\.|\$150|every exception/);
  assert.match(spoken, /TheFloridaBuzz\.com/);
});
