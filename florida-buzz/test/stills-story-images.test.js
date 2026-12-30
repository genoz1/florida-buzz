'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const { Jimp } = require('jimp');
const { dec29 } = require('./fixtures/podcast-stories.json');
const recorded = require('./fixtures/story-images.json');
const { validateGeneratedImage } = require('../lib/imageValidation');
const { config } = require('../lib/podcasts/config');
const { createMemoryStore } = require('../lib/podcasts/memoryStore');
const { withArticleText } = require('../lib/podcasts/stillArticles');
const { REVIEW_VERSION } = require('../lib/podcasts/stillBriefs');
const { STORY_IMAGE_CHECKS, fitStoryImage, mentionsGarbledText, storyImageKind } = require('../lib/podcasts/storyImages');
const { createVideoPipeline } = require('../lib/podcasts/videoPipeline');
const { buildScenePlan } = require('../lib/podcasts/videoPlan');
const { createYoutubeStillsReview, getStillsBoard } = require('../lib/podcasts/youtubeStillsReview');

const HOST = 'https://x.supabase.co/storage/v1/object/public/article-images';
const passing = Object.fromEntries(Object.keys(STORY_IMAGE_CHECKS).map((name) => [name, true]));
const accept = (shows, extra = {}) => ({ acceptable: true, relevanceAcceptable: true, issues: [], correction: '', checks: passing, shows, ...extra });
const isStoryCheck = (input) => Boolean(input.passageCount);
const isDescription = (input) => /already used in the video and is not being judged/.test(input.reviewQuestion);

let serial = 0;
async function picture(width = 800, height = 450) {
  serial += 1;
  const seed = serial;
  const img = new Jimp({ width, height, color: 0xffffffff });
  img.scan(0, 0, width, height, function paint(x, y, idx) {
    this.bitmap.data[idx] = (x * 3 + seed * 17) % 256;
    this.bitmap.data[idx + 1] = (y * 5 + seed * 11) % 256;
    this.bitmap.data[idx + 2] = (x + y + seed * 7) % 256;
  });
  return img.getBuffer('image/jpeg');
}

const withImages = (rows, episode = dec29) => ({
  ...episode,
  sources: episode.sources.map((source) => {
    const row = rows.find((entry) => source.source_kind === 'article' && source.title.includes(entry.match));
    return row ? { ...source, image_url: row.image_url } : source;
  }),
});
const only = (match, image_url = `${HOST}/ai-article-0123456789abcdef.jpg`) => withImages([{ match, image_url }], {
  stories: [dec29.stories.find((_, i) => [/After Hours/, /Mobile/, /Redwood/, /Simu/, /Cruise/][i]?.test(match))],
  sources: dec29.sources.filter((source) => source.title.includes(match)),
});

/** A board with a fake image model. `judge` answers for story images, everything else passes. */
async function studio({ episode, judge = () => accept('A story picture', { bestPassage: 1 }), describe = () => 'a kept picture', cfg = {} }) {
  const files = new Map();
  const downloads = [];
  const prompts = [];
  const reviews = [];
  for (const source of episode.sources) if (source.image_url) files.set(source.image_url, await picture(1200, 800));
  const store = createMemoryStore();
  store.uploadBytes = async (_bucket, name, bytes) => {
    files.set(`https://example.test/${name}`, Buffer.from(bytes));
    return `https://example.test/${name}`;
  };
  const script = ['=== SEGMENT: open ===\nGeno: Hello.', ...episode.stories.map((text, i) => `=== SEGMENT: story-${i + 1} ===\nGeno: ${text}`)].join('\n');
  const sources = episode.sources.map((source) => ({ included: true, ...source }));
  const show = await store.getShow('florida-buzz-disney');
  const { id } = await store.createEpisode(show.id, { title: 'Weekly', slug: `story-images-${serial}` });
  await store.updateEpisode(id, { script_text: script });
  const pipeline = createVideoPipeline({
    cfg: { artworkBucket: 'podcast-artwork', youtubeImagesPerTopic: 2, ...cfg },
    store,
    supabase: null,
    aiText: null,
    deps: {
      retryDelayMs: 0,
      resolveScenePlan: async () => ({ plan: buildScenePlan({ scriptText: script, totalSeconds: 600, sources }) }),
      generateImage: async (prompt) => { prompts.push(prompt); return picture(); },
      fetchBuffer: async (url) => {
        downloads.push(url);
        if (!files.has(url)) throw new Error('Could not download (404)');
        return files.get(url);
      },
      validateGeneratedImage: async (buffer, input) => {
        reviews.push({ buffer, ...input });
        if (isStoryCheck(input)) return judge(input);
        return accept(isDescription(input) ? describe(buffer) : input.subject);
      },
    },
  });
  const board = createYoutubeStillsReview({ cfg: {}, store, videoPipeline: pipeline });
  const read = () => store.getEpisodeById(id);
  return {
    board, downloads, files, pipeline, prompts, read, reviews,
    items: async () => getStillsBoard(await read()).items,
    save: async (items) => store.updateEpisode(id, { outline_json: { youtube_stills: { status: 'ready_for_review', items } } }),
    prepare: async () => { await board.prepareStillsForReview(await read()); return getStillsBoard(await read()).items; },
    storyChecks: () => reviews.filter(isStoryCheck),
  };
}

const recordedJudge = (input) => Object.values(recorded.stories).concat(recorded.photo_of_a_face).find((row) => input.title.includes(row.match)).answer;
const storyRows = Object.values(recorded.stories);

test('only names written by our own news image process count as our images', () => {
  const kind = (file, options) => storyImageKind(`${HOST}/${file}`, options);
  assert.equal(kind(`ai-article-${'a'.repeat(32)}.jpg`), 'ai');
  assert.equal(kind(`src-article-${'a'.repeat(32)}.jpg`), null, 'copied photos stay off');
  assert.equal(kind(`src-article-${'a'.repeat(32)}.jpg`, { photos: true }), 'photo');
  for (const file of [`article-${'a'.repeat(32)}.jpg`, 'disney-world-lost-and-found-guide.jpg', 'review-1767100000.jpg', 'ai-article-guide.jpg', 'generated-article-abcdef0123456789.jpg']) {
    assert.equal(kind(file, { photos: true }), null, file);
  }
  assert.equal(storyImageKind('/images/article-placeholder-v1.svg', { photos: true }), null);
  assert.equal(storyImageKind(`https://elsewhere.test/ai-article-${'a'.repeat(32)}.jpg`), null);
  assert.equal(storyImageKind(''), null);
  assert.equal(config({}).youtubeStoryPhotos, false);
  assert.equal(config({ PODCASTS_STILLS_STORY_PHOTOS: 'true' }).youtubeStoryPhotos, true);
});

test('a story image fills 1920x1080 without stretching, and keeps the part with the detail', async () => {
  const draw = async (width, height, box) => {
    const img = new Jimp({ width, height, color: 0x406080ff });
    img.composite(new Jimp({ width: box.size, height: box.size, color: 0xffffffff }), box.x, box.y);
    return img.getBuffer('image/png');
  };
  const spread = async (buffer) => {
    const { bitmap } = await Jimp.read(buffer);
    const [xs, ys] = [[], []];
    for (let y = 0; y < bitmap.height; y += 1) {
      for (let x = 0; x < bitmap.width; x += 1) if (bitmap.data[(y * bitmap.width + x) * 4] > 160) { xs.push(x); ys.push(y); }
    }
    const range = (list) => list.reduce(([a, b], n) => [Math.min(a, n), Math.max(b, n)], [Infinity, -Infinity]);
    return { size: [bitmap.width, bitmap.height], x: range(xs), y: range(ys) };
  };
  // A square near the bottom edge would be cut by a trim from the middle.
  for (const [width, height, box] of [[1200, 800, { x: 500, y: 560, size: 220 }], [1200, 800, { x: 500, y: 20, size: 220 }], [1200, 900, { x: 200, y: 640, size: 240 }]]) {
    const fitted = await fitStoryImage(await draw(width, height, box));
    assert.ok(fitted.ok);
    const seen = await spread(fitted.buffer);
    assert.deepEqual(seen.size, [1920, 1080]);
    const [w, h] = [seen.x[1] - seen.x[0], seen.y[1] - seen.y[0]];
    assert.ok(Math.abs(w - h) <= 4, `a square stays square: ${w}x${h}`);
    assert.ok(Math.abs(w - box.size * 1.6) <= 6, 'the whole square is kept');
  }
  assert.match((await fitStoryImage(await picture(1000, 600))).reason, /too small/);
  assert.match((await fitStoryImage(await picture(1200, 1200))).reason, /shape/);
  assert.match((await fitStoryImage(Buffer.from('<html>not an image</html>'))).reason, /could not be opened/);
});

test('Dec 29: After Hours and mobile order use their story image, the cruise display and the book do not', async () => {
  const s = await studio({ episode: withImages(storyRows), judge: recordedJudge });
  const items = await s.prepare();
  assert.equal(items.length, 12);
  assert.ok(items.every((item) => item.status === 'ready' && item.public_url), 'every card has a picture and waits for approval');
  const cardsOf = (segment) => items.filter((item) => item.segment_slug === segment);
  for (const [segment, row] of [['story-1', recorded.stories.after_hours], ['story-2', recorded.stories.mobile_order]]) {
    const [used, other] = cardsOf(segment);
    assert.equal(used.source, 'story_image', segment);
    assert.equal(used.story_image.url, row.image_url);
    assert.equal(used.review_version, REVIEW_VERSION);
    assert.notEqual(other.source, 'story_image');
    assert.equal(other.visual_brief.story_key, used.visual_brief.story_key, 'both cards share one brief');
    // The other picture was compared with the story image.
    const made = s.reviews.find((call) => !isStoryCheck(call) && call.subject === other.visual_shot.subject);
    assert.ok(made.compareImages.some((buffer) => buffer.equals(s.files.get(used.public_url))), segment);
  }
  for (const [id, row] of [['story-5-0', recorded.stories.cruise_display], ['story-5-1', recorded.stories.cruise_display], ['story-6-0', recorded.stories.book]]) {
    const card = items.find((item) => item.id === id);
    assert.notEqual(card.source, 'story_image', id);
    assert.equal(card.story_image.used, false);
    assert.match(card.story_image.reason, new RegExp(row.reason), id);
  }
  assert.equal(items.filter((item) => item.source === 'story_image').length, 2);
  assert.equal(s.prompts.length, 10, 'two of twelve pictures are not paid for');
  assert.equal(s.storyChecks().length, 4, 'one check for each story image');
  assert.equal(new Set(items.map((item) => item.public_url)).size, 12);
});

test('the Harry Potter image is refused although our own process made it', async () => {
  const story = dec29.sources.find((source) => source.title.includes('Harry Potter'));
  const episode = withImages(storyRows, { stories: [`${story.title}. ${story.summary} The Harry Potter films climbed on HBO Max after the series debut, and Harry Potter fans watched at home.`], sources: [story] });
  const s = await studio({ episode, judge: recordedJudge });
  const items = await s.prepare();
  assert.equal(s.storyChecks().length, 1);
  assert.ok(items.every((item) => item.status === 'ready' && item.source !== 'story_image' && /does not look like this story/.test(item.story_image.reason)));
});

test('a story image is refused for each fault, and a new picture is made', async (t) => {
  for (const name of Object.keys(STORY_IMAGE_CHECKS)) {
    await t.test(name, async () => {
      const s = await studio({
        episode: only('After Hours'),
        judge: () => ({ ...accept('A castle at night', { bestPassage: 1 }), acceptable: false, issues: [STORY_IMAGE_CHECKS[name]], checks: { ...passing, [name]: false } }),
      });
      const items = await s.prepare();
      assert.ok(items.every((item) => item.status === 'ready' && item.source !== 'story_image'));
      assert.equal(items[0].story_image.reason, STORY_IMAGE_CHECKS[name]);
      assert.equal(s.prompts.length, 2);
    });
  }
  await t.test('garbled lettering the reviewer describes but lets through', async () => {
    const s = await studio({ episode: only('After Hours'), judge: () => accept('A stack of books. The author name on the spines is scrambled.', { bestPassage: 1 }) });
    assert.match((await s.prepare())[0].story_image.reason, /garbled/);
  });
  assert.equal(mentionsGarbledText('A stage with no garbled text. The sign is blank.'), false);
});

test('the image goes on the card it fits best, and only its own fit counts', async () => {
  const s = await studio({ episode: only('Cruise'), judge: () => accept('Old footage and artifacts', { bestPassage: 2 }) });
  const items = await s.prepare();
  assert.deepEqual(items.map((item) => item.source === 'story_image'), [false, true]);
  assert.match(s.storyChecks()[0].reviewQuestion, /Passage 1,[\s\S]*Passage 2,/);
  assert.equal(s.storyChecks()[0].passageCount, 2);
  const none = await studio({ episode: only('Cruise'), judge: () => accept('A beach', { bestPassage: 0 }) });
  assert.ok((await none.prepare()).every((item) => item.source !== 'story_image'));
});

test('copied photos are not even opened until they are turned on, and a face always means a new picture', async () => {
  const photo = recorded.photo_of_a_face;
  const off = await studio({ episode: only('Simu', photo.image_url), judge: () => accept('A stage', { bestPassage: 1 }) });
  const items = await off.prepare();
  assert.equal(off.downloads.includes(photo.image_url), false);
  assert.equal(off.storyChecks().length, 0);
  assert.ok(items.every((item) => item.status === 'ready' && !item.story_image));
  const on = await studio({ episode: only('Simu', photo.image_url), judge: recordedJudge, cfg: { youtubeStoryPhotos: true } });
  assert.ok((await on.prepare()).every((item) => item.status === 'ready' && item.source !== 'story_image'));
  assert.match(on.storyChecks()[0].reviewQuestion, /is a photograph from the article/);
  assert.match(on.storyChecks()[0].reviewInstructions, /Never decide who someone is from their looks/);
});

test('one image is never used twice, even when two stories share it', async () => {
  const shared = `${HOST}/ai-article-00112233445566778899aabbccddeeff.jpg`;
  const s = await studio({ episode: withImages([{ match: 'After Hours 2027', image_url: shared }, { match: 'Cruise Line Display', image_url: `${shared}?v=2` }]) });
  assert.equal((await s.prepare()).filter((item) => item.source === 'story_image').length, 1);
});

test('an image that cannot be opened or checked costs nothing, and can be offered again', async () => {
  const missing = await studio({ episode: only('After Hours') });
  missing.files.delete(`${HOST}/ai-article-0123456789abcdef.jpg`);
  assert.ok((await missing.prepare()).every((item) => item.status === 'ready' && !item.story_image));

  let down = true;
  const s = await studio({ episode: only('After Hours'), judge: () => { if (down) throw new Error('busy'); return accept('A canopy', { bestPassage: 1 }); } });
  const items = await s.prepare();
  assert.ok(items.every((item) => item.status === 'ready' && !item.story_image));
  down = false;
  await s.board.rejectStillsBulk(await s.read(), items.map((item) => item.id));
  assert.equal((await s.items()).filter((item) => item.source === 'story_image').length, 1);
});

test('reject and regenerate always makes a new picture, and the story image does not come back', async () => {
  const s = await studio({ episode: only('After Hours') });
  const first = await s.prepare();
  assert.equal(first[0].source, 'story_image');
  await s.board.rejectStill(await s.read(), first[0].id);
  let items = await s.items();
  assert.equal(items[0].source, 'ai_specific_subject');
  assert.notEqual(items[0].public_url, first[0].public_url);
  assert.equal(items[1].public_url, first[1].public_url, 'the other card is left alone');
  await s.board.rejectStillsBulk(await s.read(), items.map((item) => item.id));
  items = await s.items();
  assert.ok(items.every((item) => item.status === 'ready' && item.source === 'ai_specific_subject'));
  assert.equal(s.storyChecks().length, 1, 'it is checked once');

  // One card at a time never brings in a story image either.
  const older = await studio({ episode: only('After Hours') });
  const cards = (await older.prepare()).map(({ story_image: _s, ...item }) => ({ ...item, source: 'ai_specific_subject' }));
  await older.save(cards);
  await older.board.rejectStill(await older.read(), cards[0].id);
  assert.equal((await older.items())[0].source, 'ai_specific_subject');
});

test('a card with a direction gets what was asked for, not the story image', async () => {
  const s = await studio({ episode: only('After Hours') });
  const cards = (await s.prepare()).map(({ story_image: _s, ...item }) => ({ ...item, source: 'ai_specific_subject' }));
  await s.save(cards);
  await s.board.rejectStillsBulk(await s.read(), cards.map((item) => item.id), '', { [cards[0].id]: 'Main Street at night with empty sidewalks' });
  const items = await s.items();
  assert.notEqual(items[0].source, 'story_image');
  assert.equal(items[1].source, 'story_image', 'it can still go on the other card');
});

test('keeping two cards and redoing ten: kept cards are untouched, and a story image that repeats one is not used', async () => {
  const kept = new Map();
  const s = await studio({ episode: withImages(storyRows), judge: recordedJudge, describe: (buffer) => [...kept].find(([bytes]) => bytes.equals(buffer))?.[1] || 'unknown' });
  const built = await s.prepare();
  // Cards as the older code left them: no brief, no description, no story image.
  const old = [];
  for (const [i, { visual_brief: _b, visual_shot: _v, review_shows: _r, review_version: _w, story_image: _s, generation_attempts: _g, ...item }] of built.entries()) {
    const url = `https://example.test/old-${item.id}.png`;
    s.files.set(url, await picture());
    old.push({ ...item, public_url: url, source: 'ai_specific_subject', subject: item.label, status: [0, 11].includes(i) ? 'approved' : 'ready' });
  }
  kept.set(s.files.get(old[0].public_url), 'The glowing blue TRON canopy over the coaster track at night.');
  kept.set(s.files.get(old[11].public_url), 'A dark closed clothing store with mannequins.');
  await s.save(old);
  s.prompts.length = 0;
  s.reviews.length = 0;
  await s.board.rejectStillsBulk(await s.read(), old.slice(1, 11).map((item) => item.id));
  const items = await s.items();
  for (const i of [0, 11]) assert.deepEqual([items[i].status, items[i].public_url, items[i].story_image || null], ['approved', old[i].public_url, null]);
  assert.ok(items.slice(1, 11).every((item) => item.status === 'ready' && item.public_url !== old.find((card) => card.id === item.id).public_url));
  assert.deepEqual(items.filter((item) => item.source === 'story_image').map((item) => item.id), ['story-2-0']);
  assert.match(items[1].story_image.reason, /too much like another picture/, 'the kept card already shows TRON at night');
  assert.equal(s.prompts.length, 9);
  assert.equal(s.storyChecks()[0].passageCount, 1, 'only the card being redone is considered');
});

test('the card says it is the story image, links to the story, and still needs approval', async () => {
  const file = path.join(__dirname, '../views/admin-podcast-episode.ejs');
  const source = fs.readFileSync(file, 'utf8');
  const start = source.indexOf("<% if (item.source && item.source !== 'story_image')");
  const block = source.slice(start, source.indexOf('<% if (item.segment_slug)', start));
  const card = (item) => ejs.render(`<p>${block}`, { item }).replace(/\s+/g, ' ');
  const used = card({ source: 'story_image', story_image: { used: true, article_url: 'https://thefloridabuzz.com/article/x', title: 'After <Hours>' } });
  assert.match(used, /<strong>Story image\.<\/strong> This is the picture already on the story: <a href="https:\/\/thefloridabuzz\.com\/article\/x"[^>]*>After &lt;Hours&gt;<\/a>/);
  assert.match(card({ source: 'ai_specific_subject', story_image: { used: false, reason: 'It is garbled.' } }), /Story image not used: It is garbled\./);
  assert.doesNotMatch(card({ source: 'ai_specific_subject', story_image: { used: true } }), /Story image/, 'a new picture is not labelled as the story image');
  assert.doesNotMatch(source, /licensed image|youtube-stills\/[^"]*\/replace/i);
});

test('the image address is read with the article, by link or by slug', async () => {
  const asked = [];
  const supabase = { from: () => ({ select: (columns) => { asked.push(columns); return { in: async () => ({ data: [{ slug: 'one', body_html: '<p>One</p>', image_url: 'u1' }, { slug: 'two', body_html: '<p>Two</p>', image_url: null }], error: null }) }; } }) };
  const [one, two] = await withArticleText(supabase, [
    { source_kind: 'article', title: 'One', url: 'https://thefloridabuzz.com/article/one', article_text: 'Already here' },
    { source_kind: 'article', title: 'Two', meta: { slug: 'two' } },
  ]);
  assert.match(asked[0], /image_url/);
  assert.deepEqual([one.image_url, one.article_text], ['u1', 'Already here']);
  assert.deepEqual([two.image_url, two.article_text], [undefined, 'Two']);
});

test('the review request asks which passage fits, and an answer without one is not accepted', async (t) => {
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test';
  t.after(() => { if (previous === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous; });
  const answer = { shows: 'x', comparison: '', checks: passing, best_passage: 2, acceptable: true, relevance_acceptable: true, issues: [], correction: '' };
  let body;
  const reply = (value) => t.mock.method(globalThis, 'fetch', async (_url, options) => {
    body = JSON.parse(options.body);
    return { ok: true, json: async () => ({ status: 'completed', output_text: JSON.stringify(value) }) };
  });
  const input = { title: 'x', reviewQuestion: 'q', reviewInstructions: 'i', reviewChecks: STORY_IMAGE_CHECKS };
  let mock = reply(answer);
  assert.equal((await validateGeneratedImage(Buffer.from('image'), { ...input, passageCount: 2 })).bestPassage, 2);
  assert.deepEqual(body.text.format.schema.properties.best_passage.enum, [0, 1, 2]);
  assert.ok(body.text.format.schema.required.includes('best_passage'));
  await validateGeneratedImage(Buffer.from('image'), input);
  assert.equal(body.text.format.schema.properties.best_passage, undefined, 'other reviews are unchanged');
  mock.mock.restore();
  mock = reply({ ...answer, best_passage: undefined });
  await assert.rejects(validateGeneratedImage(Buffer.from('image'), { ...input, passageCount: 2 }), /passage/);
});
