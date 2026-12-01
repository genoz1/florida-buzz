'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SOCIAL_ACCOUNTS,
  trackSocialUrl,
  trackSocialText,
  fitSocialText,
  facebookTrackingAccount,
  socialProfileDestination,
  forwardSocialTracking,
  shortStoryUrl,
  clickHereStoryLine,
} = require('../lib/socialTracking');

const article = 'https://thefloridabuzz.com/article/rope-drop?park=mk#tips';
const urls = (text) => (text.match(/https?:\/\/[^\s]+/g) || []).map((value) => new URL(value));
const response = (data) => ({
  ok: true,
  status: 200,
  json: async () => data,
  text: async () => JSON.stringify(data),
});

function checkShortArticle(value, account) {
  const url = new URL(value);
  assert.equal(url.pathname, `/go/s/${SOCIAL_ACCOUNTS[account].code}/rope-drop`);
  assert.equal(url.search, '');
  return url;
}

function checkTagged(value, account) {
  const url = new URL(value);
  assert.equal(url.searchParams.get('utm_source'), SOCIAL_ACCOUNTS[account].source);
  assert.equal(url.searchParams.get('utm_medium'), 'organic_social');
  assert.equal(url.searchParams.get('utm_campaign'), SOCIAL_ACCOUNTS[account].campaign);
  assert.ok(url.searchParams.get('utm_content'));
  return url;
}

test('article links publish as short /go/s vanity URLs per account', () => {
  for (const account of Object.keys(SOCIAL_ACCOUNTS)) {
    const link = trackSocialUrl(article, { account });
    checkShortArticle(link, account);
    assert.equal(trackSocialUrl(link, { account }), link);
  }
  // Short vanity URLs already encode the publishing account — do not retag across platforms.
  assert.equal(
    trackSocialUrl(trackSocialUrl(article, { account: 'pinterest' }), { account: 'facebook' }),
    shortStoryUrl('pinterest', 'rope-drop')
  );
});

test('non-article site pages still receive query UTMs; external links stay intact', () => {
  checkTagged(trackSocialUrl('https://thefloridabuzz.com/dining?park=mk', { account: 'threads' }), 'threads');
  for (const value of [
    'https://disneyworld.disney.go.com/?affiliate=123',
    'https://thefloridabuzz.com.evil.test/',
    'not a URL',
    'mailto:a@example.com',
    'https://thefloridabuzz.com/admin/auth?key=example',
  ]) {
    assert.equal(trackSocialUrl(value, { account: 'facebook' }), value);
  }
  assert.equal(trackSocialText(undefined, { account: 'threads' }), undefined);
  const out = trackSocialText(
    'Tip (https://thefloridabuzz.com/dining?park=mk). Source: https://example.com/a.',
    { account: 'threads' }
  );
  assert.match(out, /utm_content=dining\)\./);
  assert.match(out, /park=mk/);
  assert.ok(out.endsWith('https://example.com/a.'));
});

test('clickHereStoryLine keeps a short readable CTA', () => {
  assert.equal(
    clickHereStoryLine('https://thefloridabuzz.com/go/s/fb/rope-drop'),
    'Click here for the full story:\nhttps://thefloridabuzz.com/go/s/fb/rope-drop'
  );
  assert.match(clickHereStoryLine('https://x.test/a', { kind: 'tip' }), /Click here for the full tip/);
});

test('profile redirects cover every account and legacy short links retain attribution', () => {
  for (const account of Object.keys(SOCIAL_ACCOUNTS)) {
    assert.equal(checkTagged(socialProfileDestination(account), account).searchParams.get('utm_content'), 'profile');
  }
  assert.equal(socialProfileDestination('__proto__'), null);
  const profile = 'https://thefloridabuzz.com/go/social/facebook-tips';
  assert.equal(trackSocialUrl(profile, { account: 'facebook' }), profile);
  const dest = new URL('https://thefloridabuzz.com/buzz/demo?utm_source=facebook');
  forwardSocialTracking(dest, {
    utm_campaign: 'disney_world_tips_daily',
    utm_content: ['bad'],
    redirect: 'https://evil.test',
  });
  assert.equal(dest.searchParams.get('utm_campaign'), 'disney_world_tips_daily');
  assert.equal(dest.searchParams.has('redirect'), false);
  assert.equal(dest.searchParams.has('utm_content'), false);
});

test('Threads text fitting keeps complete short links and Unicode within 500 bytes', () => {
  const link = trackSocialUrl(article, { account: 'threads' });
  const out = fitSocialText('✨ Magic park day! '.repeat(50) + '\n' + link, 500);
  assert.ok(Buffer.byteLength(out) <= 500);
  assert.ok(out.endsWith(link));
  assert.doesNotMatch(out, /\uFFFD/);
});

test('actual Facebook feed/photo/video/comment payloads use short story links', async (t) => {
  const { postToFacebookPage } = require('../lib/facebook');
  const bodies = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    bodies.push({ url: String(url), body: JSON.parse(options.body) });
    return response({ id: 'post', post_id: 'post' });
  });
  for (const account of ['facebook', 'facebook-tips']) {
    for (const kind of ['feed', 'photos', 'videos', 'comment']) {
      bodies.length = 0;
      await postToFacebookPage({
        pageId: account,
        accessToken: 'test',
        pageKey: account === 'facebook-tips' ? 'tips' : 'main',
        message: 'Plan a park day: ' + article,
        link: article,
        imageUrl: ['photos', 'comment'].includes(kind) ? 'https://cdn.example.com/image.jpg' : undefined,
        videoUrl: kind === 'videos' ? 'https://cdn.example.com/video.mp4' : undefined,
        linkPlacement: kind === 'comment' ? 'first_comment' : 'caption',
        firstCommentText: kind === 'comment' ? 'Click here for the full tip:\n' + article : null,
      });
      const links = bodies
        .flatMap(({ body }) => [body.message, body.caption, body.description, body.link].filter(Boolean))
        .flatMap(urls);
      assert.ok(links.length);
      for (const url of links) checkShortArticle(url.toString(), account);
      if (kind === 'comment') assert.ok(bodies.some((row) => row.url.endsWith('/comments')));
    }
  }
  assert.equal(
    facebookTrackingAccount({ pageId: 'tips-id', env: { FB_TIPS_PAGE_ID: 'tips-id' } }),
    'facebook-tips'
  );
});

test('direct Facebook Reels and Pinterest raw-link overrides also get short tags', async (t) => {
  const { publishFacebookReel } = require('../lib/facebook');
  let final;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (String(url).includes('rupload')) return response({ success: true });
    const body = JSON.parse(options.body);
    if (body.upload_phase === 'start') return response({ video_id: 'v', upload_url: 'https://rupload.facebook.com/v' });
    final = body;
    return response({ success: true });
  });
  await publishFacebookReel({
    pageId: 'tips',
    accessToken: 'test',
    logPlatform: 'facebook_tips',
    videoUrl: 'https://cdn.example.com/video.mp4',
    description: 'Guide: ' + article,
  });
  checkShortArticle(urls(final.description)[0].toString(), 'facebook-tips');
  const { createPin, resetTokenCacheForTests } = require('../lib/pinterest');
  resetTokenCacheForTests();
  await createPin(
    { imageUrl: 'https://cdn.example.com/image.jpg', link: article, title: 'Tip' },
    {
      env: { PINTEREST_ACCESS_TOKEN: 'test', PINTEREST_BOARD_ID: 'board' },
      fetchImpl: async (url, options) => {
        checkShortArticle(JSON.parse(options.body).link, 'pinterest');
        return response({ id: 'pin' });
      },
    }
  );
});

test('Instagram and Threads API payloads use short story links', async (t) => {
  const keys = ['INSTAGRAM_USER_ID', 'INSTAGRAM_ACCESS_TOKEN', 'THREADS_USER_ID', 'THREADS_ACCESS_TOKEN'];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) process.env[key] = 'test';
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  require('../lib/metaSocialTokens').resetMetaTokenCacheForTests();
  const bodies = [];
  t.mock.method(global, 'fetch', async (url, options = {}) => {
    if (String(url).includes('refresh_access_token')) {
      return response({ access_token: 'refreshed', expires_in: 9999999 });
    }
    if (options.body) bodies.push(JSON.parse(options.body));
    return response({ id: 'post', status_code: 'FINISHED', status: 'FINISHED' });
  });
  await require('../lib/instagram').createPost({
    imageUrl: 'https://cdn.example.com/image.jpg',
    caption: 'Tip ' + article,
  });
  await require('../lib/threads').createPost({ text: 'Plan '.repeat(100) + article });
  const ig = bodies.find((body) => body.caption);
  checkShortArticle(urls(ig.caption)[0].toString(), 'instagram');
  assert.equal(ig.image_url, 'https://cdn.example.com/image.jpg');
  const th = bodies.find((body) => body.text);
  checkShortArticle(urls(th.text)[0].toString(), 'threads');
  assert.ok(Buffer.byteLength(th.text) <= 500);
});

test('YouTube metadata updates retag site article links to short vanity URLs', async () => {
  const { updateVideoSnippet } = require('../lib/podcasts/youtubeClient');
  await updateVideoSnippet({
    token: 'test',
    videoId: 'v',
    title: 'Guide',
    description: 'Guide: ' + article + '\nSource: https://disneyworld.disney.go.com/',
    fetchImpl: async (url, options) => {
      const description = JSON.parse(options.body).snippet.description;
      checkShortArticle(urls(description)[0].toString(), 'youtube');
      assert.equal(urls(description)[1].toString(), 'https://disneyworld.disney.go.com/');
      return response({ id: 'v' });
    },
  });
});

test('live HTTP routes: profile + short story redirects apply GA4 tags', async (t) => {
  const express = require('express');
  const app = express();
  app.use(require('../routes/main'));
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const account of Object.keys(SOCIAL_ACCOUNTS)) {
    const result = await fetch(`${origin}/go/social/${account}`, { redirect: 'manual' });
    assert.equal(result.status, 302);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    checkTagged(result.headers.get('location'), account);
  }
  for (const account of Object.keys(SOCIAL_ACCOUNTS)) {
    const code = SOCIAL_ACCOUNTS[account].code;
    const result = await fetch(`${origin}/go/s/${code}/rope-drop`, { redirect: 'manual' });
    assert.equal(result.status, 302);
    const location = new URL(result.headers.get('location'), 'https://thefloridabuzz.com');
    assert.equal(location.pathname, '/article/rope-drop');
    checkTagged(location.toString(), account);
  }
  for (const path of ['/go/buzz/demo', '/go/ig/demo']) {
    const result = await fetch(
      `${origin}${path}?utm_source=threads&utm_medium=organic_social&utm_campaign=florida_buzz&utm_content=demo`,
      { redirect: 'manual' }
    );
    assert.equal(result.status, 302);
    checkTagged(new URL(result.headers.get('location'), 'https://thefloridabuzz.com').toString(), 'threads');
  }
});
