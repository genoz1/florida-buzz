'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  IMAGE_ERROR_KINDS,
  ImageApiError,
  assertLicensedStillReplacement,
  buildSupportPack,
  classifyImageApiFailure,
  createImageApiError,
  shouldReuseExistingStill,
  shouldStopAutomaticStillGeneration,
} = require('../lib/imageApiErrors');
const { generateImage, editImageFromReference, IMAGE_MODEL } = require('../lib/openai');
const { generateValidatedImageResult } = require('../lib/imageGen');
const { createYoutubeStillsReview, getStillsBoard } = require('../lib/podcasts/youtubeStillsReview');
const { createMemoryStore } = require('../lib/podcasts/memoryStore');
const { buildSpecificSubjectPrompt } = require('../lib/podcasts/videoVisuals');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5WQAAAAASUVORK5CYII=',
  'base64'
);

function moderationBody(stage, categories = ['other']) {
  return JSON.stringify({
    error: {
      type: 'image_generation_user_error',
      code: 'moderation_blocked',
      moderation_details: {
        moderation_stage: stage,
        categories,
      },
    },
  });
}

function mockResponse({ status, body, requestId }) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return String(name).toLowerCase() === 'x-request-id' ? requestId : null;
      },
    },
    async text() {
      return body;
    },
    async json() {
      return JSON.parse(body);
    },
  };
}

test('classifies input moderation, output moderation, relevance, and temporary API failures', () => {
  const output = classifyImageApiFailure({
    httpStatus: 400,
    body: moderationBody('output'),
    requestId: 'req_output',
    model: IMAGE_MODEL,
  });
  assert.equal(output.kind, IMAGE_ERROR_KINDS.OUTPUT_MODERATION);
  assert.equal(output.moderationStage, 'output');
  assert.deepEqual(output.categories, ['other']);
  assert.equal(output.requestId, 'req_output');

  const input = classifyImageApiFailure({
    httpStatus: 400,
    body: moderationBody('input', ['harassment']),
  });
  assert.equal(input.kind, IMAGE_ERROR_KINDS.INPUT_MODERATION);

  const relevance = classifyImageApiFailure({
    message: 'no_matching_subject_image: still does not depict the story subject',
  });
  assert.equal(relevance.kind, IMAGE_ERROR_KINDS.IMAGE_RELEVANCE);

  const temporary = classifyImageApiFailure({
    httpStatus: 503,
    message: 'OpenAI image API error 503: unavailable',
  });
  assert.equal(temporary.kind, IMAGE_ERROR_KINDS.TEMPORARY_API);

  assert.equal(shouldStopAutomaticStillGeneration(output), true);
  assert.equal(shouldStopAutomaticStillGeneration(temporary), false);
});

test('generateImage records request id, model, stage, and timestamp without retrying moderation', async (t) => {
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
  });
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return mockResponse({
      status: 400,
      body: moderationBody('output'),
      requestId: 'req_e7f1b40a2cd84cda82ca586a35d2d4be',
    });
  };

  await assert.rejects(
    () => generateImage('Photoreal Disney restaurant breakfast photograph', { quality: 'high' }),
    (err) => {
      assert.equal(err instanceof ImageApiError, true);
      assert.equal(err.kind, IMAGE_ERROR_KINDS.OUTPUT_MODERATION);
      assert.equal(err.requestId, 'req_e7f1b40a2cd84cda82ca586a35d2d4be');
      assert.equal(err.model, IMAGE_MODEL);
      assert.equal(err.moderationStage, 'output');
      assert.ok(err.timestamp);
      assert.match(err.message, /moderation_blocked/);
      return true;
    }
  );
  assert.equal(calls, 1);
});

test('editImageFromReference records input moderation diagnostics', async (t) => {
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
  });
  global.fetch = async () => mockResponse({
    status: 400,
    body: moderationBody('input', ['sexual']),
    requestId: 'req_input_edit',
  });
  await assert.rejects(
    () => editImageFromReference('Place photograph', TINY_PNG),
    (err) => {
      assert.equal(err.kind, IMAGE_ERROR_KINDS.INPUT_MODERATION);
      assert.equal(err.requestId, 'req_input_edit');
      assert.equal(err.endpoint.includes('/images/edits'), true);
      return true;
    }
  );
});

test('validated generation stops after one moderation rejection and keeps diagnostics', async () => {
  let requests = 0;
  const blocked = createImageApiError({
    status: 400,
    bodyText: moderationBody('output'),
    headers: { get: () => 'req_still_block' },
    model: IMAGE_MODEL,
    endpoint: 'https://api.openai.com/v1/images/generations',
  });
  const result = await generateValidatedImageResult('Ordinary park still', { slug: 'still-moderation' }, {
    generate: async () => {
      requests += 1;
      throw blocked;
    },
    validate: async () => {
      throw new Error('must not review');
    },
    store: async () => {
      throw new Error('must not store');
    },
    maxAttempts: 2,
  });
  assert.equal(requests, 1);
  assert.equal(result.status, 'generation_failed');
  assert.equal(result.errorKind, IMAGE_ERROR_KINDS.OUTPUT_MODERATION);
  assert.equal(result.diagnostics.requestId, 'req_still_block');
  assert.equal(result.diagnostics.model, IMAGE_MODEL);
  assert.equal(result.diagnostics.moderationStage, 'output');
});

test('successful stills are reused while a sibling moderation failure stays isolated', () => {
  assert.equal(
    shouldReuseExistingStill({ status: 'ready', public_url: 'https://example.com/ok.png', source: 'ai_specific_subject' }),
    true
  );
  assert.equal(
    shouldReuseExistingStill({ status: 'ready', public_url: 'https://example.com/guest.png', source: 'reference_photo_unverified' }),
    false
  );
  assert.equal(
    shouldReuseExistingStill({ status: 'approved', public_url: 'https://example.com/ok.png' }),
    true
  );
  assert.equal(
    shouldReuseExistingStill({
      status: 'failed',
      error_kind: IMAGE_ERROR_KINDS.OUTPUT_MODERATION,
    }),
    true
  );
  assert.equal(
    shouldReuseExistingStill({ status: 'failed', error_kind: IMAGE_ERROR_KINDS.TEMPORARY_API }),
    false
  );
  assert.equal(
    shouldReuseExistingStill({ status: 'ready', public_url: 'https://example.com/ok.png' }, { force: true }),
    false
  );
});

test('rejecting one still does not regenerate a successful sibling', async () => {
  const store = createMemoryStore();
  const show = await store.getShow('florida-buzz-disney');
  const episode = await store.createEpisode(show.id, {
    title: 'Isolated stills',
    slug: 'isolated-stills',
  });
  await store.updateEpisode(episode.id, {
    status: 'published',
    outline_json: {
      youtube_stills: {
        status: 'ready_for_review',
        items: [
          {
            id: 'story-1-0',
            label: 'Good still',
            public_url: 'https://example.com/good.png',
            status: 'ready',
          },
          {
            id: 'story-1-1',
            label: 'Blocked still',
            public_url: null,
            status: 'failed',
            error_kind: 'output_moderation',
          },
        ],
      },
    },
  });

  const regenerated = [];
  const review = createYoutubeStillsReview({
    store,
    cfg: { youtubeEnabled: true },
    videoPipeline: {
      regenerateStillForReview: async (_ep, stillId) => {
        regenerated.push(stillId);
        return {
          id: stillId,
          label: 'Blocked still',
          status: 'failed',
          public_url: null,
          error: 'output_moderation',
          error_kind: 'output_moderation',
          openai_request_id: 'req_retry',
          generation_diagnostics: {
            kind: 'output_moderation',
            request_id: 'req_retry',
            request_ids: ['req_first', 'req_retry'],
            model: IMAGE_MODEL,
            moderation_stage: 'output',
            categories: ['other'],
            timestamp: '2026-12-23T14:00:00.000Z',
            block_count: 2,
            support_needed: true,
          },
          support_needed: true,
        };
      },
    },
  });

  const fresh = await store.getEpisodeById(episode.id);
  await review.rejectStill(fresh, 'story-1-1', '');
  const board = getStillsBoard(await store.getEpisodeById(episode.id));
  assert.deepEqual(regenerated, ['story-1-1']);
  assert.equal(board.items.find((item) => item.id === 'story-1-0').public_url, 'https://example.com/good.png');
  assert.equal(board.items.find((item) => item.id === 'story-1-0').status, 'ready');
  const failed = board.items.find((item) => item.id === 'story-1-1');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.support_needed, true);
  assert.match(failed.support_pack, /req_retry/);
  assert.match(failed.support_pack, /gpt-image-2.5-sunburst/);
});

test('manual licensed replacement keeps approval gated and leaves sibling stills alone', async () => {
  const store = createMemoryStore();
  const show = await store.getShow('florida-buzz-disney');
  const episode = await store.createEpisode(show.id, {
    title: 'Replace still',
    slug: 'replace-still',
  });
  await store.updateEpisode(episode.id, {
    status: 'published',
    outline_json: {
      youtube_stills: {
        status: 'ready_for_review',
        items: [
          {
            id: 'story-4-0',
            segment_slug: 'story-4',
            image_index: 0,
            label: "Minnie's Holiday Dine Breakfast",
            public_url: null,
            status: 'failed',
            error_kind: 'output_moderation',
          },
          {
            id: 'story-4-1',
            segment_slug: 'story-4',
            image_index: 1,
            label: "Minnie's Holiday Dine Breakfast",
            public_url: 'https://example.com/kept.png',
            status: 'approved',
          },
        ],
      },
    },
  });

  const review = createYoutubeStillsReview({
    store,
    cfg: { youtubeEnabled: true },
    videoPipeline: {
      saveManualStill: async (_buffer, storagePath) => ({
        publicUrl: 'https://example.com/manual.png',
        storagePath,
      }),
    },
  });

  await assert.rejects(
    () => review.replaceStillWithLicensedImage(episode, 'story-4-0', {
      file: { buffer: TINY_PNG, mimetype: 'image/png', size: TINY_PNG.length },
      license: 'All rights reserved',
      credit: 'Someone',
      sourceUrl: 'https://example.com/photo',
      subjectNote: 'Dining room',
      rightsConfirmed: '1',
    }),
    /proper license/
  );

  const saved = await review.replaceStillWithLicensedImage(await store.getEpisodeById(episode.id), 'story-4-0', {
    file: { buffer: TINY_PNG, mimetype: 'image/png', size: TINY_PNG.length },
    license: 'CC BY 4.0',
    credit: 'Jane Photographer',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Example.jpg',
    subjectNote: 'Holiday breakfast dining room at the resort',
    rightsConfirmed: '1',
  });
  const replaced = saved.board.items.find((item) => item.id === 'story-4-0');
  const sibling = saved.board.items.find((item) => item.id === 'story-4-1');
  assert.equal(replaced.status, 'ready');
  assert.equal(replaced.source, 'manual_licensed_upload');
  assert.equal(replaced.public_url, 'https://example.com/manual.png');
  assert.match(replaced.reference_credit, /CC BY 4.0/);
  assert.equal(sibling.status, 'approved');
  assert.equal(sibling.public_url, 'https://example.com/kept.png');
  assert.equal(saved.board.status, 'ready_for_review');
});

test('support pack includes request ids for repeated harmless blocks', () => {
  const pack = buildSupportPack({
    episodeId: 'ep-1',
    stillId: 'story-6-0',
    label: "A Grown-Up's Guide to Meeting Disney",
    diagnostics: {
      model: IMAGE_MODEL,
      moderation_stage: 'output',
      categories: ['other'],
      request_ids: ['req_e7f1b40a2cd84cda82ca586a35d2d4be', 'req_a446fa585c734815a14998517ef980e'],
      timestamp: '2026-12-22T19:40:00.000Z',
      http_status: 400,
      code: 'moderation_blocked',
      type: 'image_generation_user_error',
      block_count: 2,
    },
  });
  assert.match(pack, /req_e7f1b40a2cd84cda82ca586a35d2d4be/);
  assert.match(pack, /moderation_stage: output/);
  assert.match(pack, /Prompts were not rewritten/);
});

test('specific-subject prompt stays photoreal and story-locked', () => {
  const prompt = buildSpecificSubjectPrompt({
    label: "Minnie's Holiday Dine Breakfast",
    category: 'disney-world-news',
    narration: 'The Hollywood Studios breakfast costs less than other character meals.',
  });
  assert.match(prompt, /Minnie's Holiday Dine Breakfast/);
  assert.match(prompt, /Photorealistic editorial travel photograph/);
  assert.match(prompt, /restaurant|buffet|holiday decorations/i);
  assert.match(prompt, /unknown or random guest/i);
  const source = fs.readFileSync(path.join(__dirname, '../lib/openai.js'), 'utf8');
  assert.doesNotMatch(source, /moderation:\s*['"]low['"]/);
  const pipeline = fs.readFileSync(path.join(__dirname, '../lib/podcasts/videoPipeline.js'), 'utf8');
  assert.match(pipeline, /shouldStopAutomaticStillGeneration/);
  assert.match(pipeline, /shouldReuseExistingStill/);
  assert.doesNotMatch(pipeline, /CURATED_COMMONS_FILES/);
  const dispatcher = fs.readFileSync(path.join(__dirname, '../scripts/job-dispatcher.js'), 'utf8');
  assert.equal(dispatcher.includes('shouldStopAutomaticStillGeneration'), false);
});

test('licensed replacement rejects missing rights confirmation', () => {
  assert.throws(
    () => assertLicensedStillReplacement({
      file: { buffer: TINY_PNG, mimetype: 'image/jpeg', size: TINY_PNG.length },
      license: 'CC0',
      credit: 'Pool',
      sourceUrl: 'https://example.com/a.jpg',
      subjectNote: 'Castle exterior',
      rightsConfirmed: '',
    }),
    /right to use/
  );
});
