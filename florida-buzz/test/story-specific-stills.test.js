'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Jimp } = require('jimp');
const { createVideoPipeline } = require('../lib/podcasts/videoPipeline');
const { createYoutubeStillsReview, getStillsBoard } = require('../lib/podcasts/youtubeStillsReview');
const { createMemoryStore } = require('../lib/podcasts/memoryStore');
const { inspectStillBuffer } = require('../lib/podcasts/stillImageGate');
const { IMAGE_ERROR_KINDS } = require('../lib/imageApiErrors');
const {
  extractSpecificSubject,
  looksLikePeoplePrimaryText,
  referenceMatchesSubject,
} = require('../lib/podcasts/placeReferencePhoto');
const { buildSpecificSubjectPrompt } = require('../lib/podcasts/videoVisuals');

async function photoBuffer(seed = 1, width = 800, height = 450) {
  const img = new Jimp({ width, height, color: 0xffffffff });
  img.scan(0, 0, width, height, function paint(x, y, idx) {
    this.bitmap.data[idx] = (x * 3 + seed * 17) % 256;
    this.bitmap.data[idx + 1] = (y * 5 + seed * 11) % 256;
    this.bitmap.data[idx + 2] = (x + y + seed * 7) % 256;
    this.bitmap.data[idx + 3] = 255;
  });
  return img.getBuffer('image/png');
}

async function blankBuffer() {
  const img = new Jimp({ width: 800, height: 450, color: 0xffffffff });
  return img.getBuffer('image/png');
}

function wrapStore(store) {
  const files = new Map();
  store.uploadBytes = async (_bucket, storagePath, bytes) => {
    files.set(storagePath, Buffer.from(bytes));
    return `https://example.test/${storagePath}`;
  };
  store._files = files;
  return store;
}

function scenePlan(scenes) {
  return async () => ({
    plan: {
      scenes: scenes.map((scene, index) => ({
        kind: 'topic',
        durationSeconds: 8,
        category: 'disney-world-news',
        prompt: scene.prompt || scene.label,
        caption: scene.caption || scene.label,
        imageIndex: scene.imageIndex || 0,
        visualKey: `visual-${index}`,
        segmentSlug: scene.segmentSlug,
        label: scene.label,
      })),
    },
  });
}

function acceptedGenerator(buffer, calls) {
  return async (_prompt, _context, opts) => {
    calls.push({ prompt: _prompt, usedGenerate: typeof opts.generate === 'function' });
    const generated = await opts.generate(_prompt);
    await opts.store(generated || buffer);
    return { status: 'accepted', generationAttempts: 1, reviewAttempts: 1 };
  };
}

test('decode gate rejects blank, tiny, and undecodable stills', async () => {
  assert.equal((await inspectStillBuffer(await blankBuffer())).reason, 'blank_image');
  assert.equal((await inspectStillBuffer(Buffer.from('{"statusCode":"404"}'))).reason, 'undecodable_image');
  const tiny = await photoBuffer(2, 32, 32);
  assert.equal((await inspectStillBuffer(tiny)).ok, false);
  assert.equal((await inspectStillBuffer(await photoBuffer(3))).ok, true);
});

test('venue stories reject generic park references and guest wording', () => {
  assert.match(extractSpecificSubject("Minnie's Holiday Dine Breakfast"), /restaurant|breakfast|holiday/i);
  assert.match(extractSpecificSubject('Hurly-Burly Midnight Closing'), /Hurly-Burly/i);
  assert.equal(
    referenceMatchesSubject(
      { title: 'File:Disney BoardWalk Inn exterior.jpg', query: 'BoardWalk Inn' },
      { label: 'Hurly-Burly Midnight Closing', prompt: 'lounge closes at midnight' }
    ),
    false
  );
  assert.equal(looksLikePeoplePrimaryText('guest posing with Goofy thumbs-up'), true);
  const prompt = buildSpecificSubjectPrompt({
    label: 'Adult Character Meetings',
    narration: 'Adult guests can enjoy character greetings without overthinking the moment.',
  });
  assert.match(prompt, /meet-and-greet|greeting/i);
  assert.match(prompt, /unknown or random guest/i);
});

test('article, reference, and park photos are never saved as the final still', async () => {
  const store = wrapStore(createMemoryStore());
  const show = await store.getShow('florida-buzz-disney');
  const episode = await store.createEpisode(show.id, { title: 'Fallback', slug: 'fallback' });
  const articleHero = await photoBuffer(11);
  const generated = await photoBuffer(22);
  const parkPhoto = await photoBuffer(33);
  const calls = [];
  const pipeline = createVideoPipeline({
    cfg: { artworkBucket: 'podcast-artwork' },
    store,
    supabase: null,
    deps: {
      findPlaceReferencePhoto: async () => ({
        source: 'florida_buzz_article',
        imageOrigin: 'generated',
        useAsIs: true,
        title: 'Hurly-Burly BoardWalk hero',
        buffer: articleHero,
        mimeType: 'image/png',
      }),
      validateGeneratedImage: async () => ({
        acceptable: true,
        issues: [],
        correction: '',
      }),
      generateValidatedImageResult: async (_prompt, _ctx, opts) => {
        calls.push('generate');
        const buffer = await opts.generate('prompt');
        await opts.store(buffer);
        return { status: 'rejected', correction: 'generated draft missed the venue' };
      },
      generateImage: async () => generated,
      editImageFromReference: async () => generated,
    },
  });

  const result = await pipeline.buildVerifiedTopicStill({
    label: 'Hurly-Burly Midnight Closing',
    category: 'disney-world-news',
    prompt: 'Hurly-Burly lounge closing time',
    caption: 'Hurly-Burly will close at midnight.',
    visualKey: 'hurly-0',
    segmentSlug: 'story-5',
    imageIndex: 0,
  }, { episode, force: true, forReview: true });

  assert.equal(result.ok, false);
  assert.equal(calls.length >= 1, true);
  const saved = [...store._files.values()];
  assert.equal(saved.some((buffer) => buffer.equals(articleHero)), false);
  assert.equal(saved.some((buffer) => buffer.equals(parkPhoto)), false);
  assert.equal(saved.length, 0);
});

test('guest photographs are not accepted as the final still', async () => {
  const store = wrapStore(createMemoryStore());
  const show = await store.getShow('florida-buzz-disney');
  const episode = await store.createEpisode(show.id, { title: 'Guest', slug: 'guest' });
  const guestPhoto = await photoBuffer(44);
  const generated = await photoBuffer(55);
  let edited = 0;
  const pipeline = createVideoPipeline({
    cfg: { artworkBucket: 'podcast-artwork' },
    store,
    supabase: null,
    deps: {
      findPlaceReferencePhoto: async () => ({
        source: 'florida_buzz_article',
        imageOrigin: 'sourced',
        title: 'Guest posing with Goofy at holiday breakfast',
        query: "Minnie's Holiday Dine",
        buffer: guestPhoto,
        mimeType: 'image/png',
        subjectKind: 'people',
      }),
      validateGeneratedImage: async (buffer) => ({
        acceptable: !buffer.equals(guestPhoto),
        issues: buffer.equals(guestPhoto) ? ['unknown guest is the central subject'] : [],
        correction: buffer.equals(guestPhoto) ? 'unknown guest is the central subject' : '',
      }),
      generateValidatedImageResult: acceptedGenerator(generated, []),
      generateImage: async () => generated,
      editImageFromReference: async () => {
        edited += 1;
        return guestPhoto;
      },
    },
  });

  const result = await pipeline.buildVerifiedTopicStill({
    label: "Minnie's Holiday Dine Breakfast",
    category: 'disney-world-news',
    prompt: 'Holiday character breakfast at Hollywood and Vine',
    caption: 'The buffet includes Mickey waffles and holiday decorations.',
    visualKey: 'minnie-0',
    segmentSlug: 'story-4',
    imageIndex: 0,
  }, { episode, force: true, forReview: true });

  assert.equal(result.ok, true);
  assert.equal(result.source, 'ai_specific_subject');
  assert.equal(edited, 0);
  assert.equal(result.buffer.equals(guestPhoto), false);
  assert.equal((await inspectStillBuffer(result.buffer)).ok, true);
});

test('blank or undecodable generated images cannot become READY', async () => {
  const store = wrapStore(createMemoryStore());
  const show = await store.getShow('florida-buzz-disney');
  const episode = await store.createEpisode(show.id, {
    title: 'Blank',
    slug: 'blank',
    script_text: '[story-5]\nHurly-Burly closes at midnight.',
  });
  const blank = await blankBuffer();
  const pipeline = createVideoPipeline({
    cfg: { artworkBucket: 'podcast-artwork' },
    store,
    supabase: null,
    deps: {
      resolveScenePlan: scenePlan([
        { segmentSlug: 'story-5', label: 'Hurly-Burly Midnight Closing' },
      ]),
      findPlaceReferencePhoto: async () => null,
      validateGeneratedImage: async () => ({ acceptable: true, issues: [], correction: '' }),
      generateValidatedImageResult: acceptedGenerator(blank, []),
      generateImage: async () => blank,
    },
  });

  const board = await pipeline.prepareStillsBoard(episode, { force: true });
  assert.equal(board.items[0].status, 'failed');
  assert.equal(board.items[0].public_url, null);
  assert.match(String(board.items[0].error), /blank_image|undecodable|image_relevance|rejected/i);

  const undecodablePipeline = createVideoPipeline({
    cfg: { artworkBucket: 'podcast-artwork' },
    store,
    supabase: null,
    deps: {
      findPlaceReferencePhoto: async () => null,
      validateGeneratedImage: async () => ({ acceptable: true, issues: [], correction: '' }),
      generateValidatedImageResult: acceptedGenerator(Buffer.from('{"not":"an image"}'), []),
      generateImage: async () => Buffer.from('{"not":"an image"}'),
    },
  });
  const undecodable = await undecodablePipeline.buildVerifiedTopicStill({
    label: 'Hurly-Burly Midnight Closing',
    prompt: 'lounge',
    caption: 'closes at midnight',
    visualKey: 'hurly-1',
    segmentSlug: 'story-5',
    imageIndex: 1,
  }, { episode, force: true });
  assert.equal(undecodable.ok, false);
  assert.equal(store._files.size, 0);
});

test('moderation rejection never resends a blocked subject and saves no substitute photo', async () => {
  const store = wrapStore(createMemoryStore());
  const show = await store.getShow('florida-buzz-disney');
  const episode = await store.createEpisode(show.id, { title: 'Moderation', slug: 'moderation' });
  const reference = await photoBuffer(66);
  const sent = [];
  const pipeline = createVideoPipeline({
    cfg: { artworkBucket: 'podcast-artwork' },
    store,
    supabase: null,
    deps: {
      findPlaceReferencePhoto: async () => ({
        source: 'wikimedia',
        title: 'File:Character greeting courtyard.jpg',
        query: 'character meet-and-greet location',
        buffer: reference,
        mimeType: 'image/png',
      }),
      validateGeneratedImage: async () => ({ acceptable: true, issues: [], correction: '' }),
      generateValidatedImageResult: async (prompt) => {
        sent.push(prompt);
        return {
          status: 'generation_failed',
          error: 'moderation_blocked',
          correction: 'moderation_blocked',
          errorKind: IMAGE_ERROR_KINDS.OUTPUT_MODERATION,
          diagnostics: {
            kind: IMAGE_ERROR_KINDS.OUTPUT_MODERATION,
            requestId: 'req_adult_character',
            moderationStage: 'output',
            categories: ['other'],
            model: 'gpt-image-2.5-sunburst',
          },
        };
      },
    },
  });

  const result = await pipeline.buildVerifiedTopicStill({
    label: 'Adult Character Meetings',
    category: 'disney-world-news',
    prompt: 'Adult guests meeting Disney characters',
    caption: 'Keep the greeting simple and respectful.',
    visualKey: 'character-0',
    segmentSlug: 'story-6',
    imageIndex: 0,
  }, { episode, force: true, forReview: true });

  assert.equal(result.ok, false);
  assert.ok(sent.length >= 1 && sent.length <= 5);
  assert.equal(new Set(sent).size, sent.length);
  assert.equal(result.errorKind, IMAGE_ERROR_KINDS.OUTPUT_MODERATION);
  assert.equal(result.diagnostics.requestId, 'req_adult_character');
  assert.equal(store._files.size, 0);
});

test('approved stills are preserved while one still regenerates alone', async () => {
  const store = wrapStore(createMemoryStore());
  const show = await store.getShow('florida-buzz-disney');
  const episode = await store.createEpisode(show.id, { title: 'Preserve', slug: 'preserve' });
  const approvedUrl = 'https://example.test/approved.png';
  await store.updateEpisode(episode.id, {
    status: 'published',
    outline_json: {
      youtube_stills: {
        status: 'ready_for_review',
        items: [
          {
            id: 'story-1-0',
            segment_slug: 'story-1',
            image_index: 0,
            label: 'Mexico Pavilion',
            status: 'approved',
            public_url: approvedUrl,
            source: 'ai_specific_subject',
          },
          {
            id: 'story-5-0',
            segment_slug: 'story-5',
            image_index: 0,
            label: 'Hurly-Burly Midnight Closing',
            status: 'ready',
            public_url: 'https://example.test/hurly-old.png',
            source: 'article_ai_as_is',
          },
        ],
      },
    },
  });

  const generated = await photoBuffer(77);
  const built = [];
  const pipeline = createVideoPipeline({
    cfg: { artworkBucket: 'podcast-artwork' },
    store,
    supabase: null,
    deps: {
      resolveScenePlan: scenePlan([
        { segmentSlug: 'story-1', label: 'Mexico Pavilion' },
        { segmentSlug: 'story-5', label: 'Hurly-Burly Midnight Closing' },
      ]),
      findPlaceReferencePhoto: async () => null,
      validateGeneratedImage: async () => ({ acceptable: true, issues: [], correction: '' }),
      generateValidatedImageResult: async (prompt, _ctx, opts) => {
        built.push(prompt);
        const buffer = await opts.generate(prompt);
        await opts.store(buffer);
        return { status: 'accepted' };
      },
      generateImage: async () => generated,
    },
  });

  const fresh = await store.getEpisodeById(episode.id);
  const board = await pipeline.prepareStillsBoard(fresh, {
    force: false,
    existingBoard: getStillsBoard(fresh),
  });
  const approved = board.items.find((item) => item.id === 'story-1-0');
  const rebuilt = board.items.find((item) => item.id === 'story-5-0');
  assert.equal(approved.status, 'approved');
  assert.equal(approved.public_url, approvedUrl);
  assert.equal(rebuilt.status, 'ready');
  assert.equal(rebuilt.source, 'ai_specific_subject');
  assert.equal(built.length, 1);

  const regeneratedIds = [];
  const review = createYoutubeStillsReview({
    store,
    cfg: { youtubeEnabled: true },
    videoPipeline: {
      regenerateStillForReview: async (_ep, stillId) => {
        regeneratedIds.push(stillId);
        return pipeline.regenerateStillForReview(await store.getEpisodeById(episode.id), stillId, {
          direction: 'Show the Hurly-Burly lounge entrance at night',
        });
      },
    },
  });
  await store.updateEpisode(episode.id, {
    outline_json: {
      youtube_stills: {
        status: 'ready_for_review',
        items: board.items,
      },
    },
  });
  await review.rejectStill(await store.getEpisodeById(episode.id), 'story-5-0', 'Show the lounge entrance');
  const after = getStillsBoard(await store.getEpisodeById(episode.id));
  assert.deepEqual(regeneratedIds, ['story-5-0']);
  assert.equal(after.items.find((item) => item.id === 'story-1-0').status, 'approved');
  assert.equal(after.items.find((item) => item.id === 'story-1-0').public_url, approvedUrl);
  assert.equal(after.items.find((item) => item.id === 'story-5-0').status, 'ready');
});
