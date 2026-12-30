'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Jimp } = require('jimp');
const { createVideoPipeline, planTopicVisuals } = require('../lib/podcasts/videoPipeline');
const { createMemoryStore } = require('../lib/podcasts/memoryStore');
const { buildScenePlan, captionBeatsFromSpeech, parseMarkedSegments, plainSpeech } = require('../lib/podcasts/videoPlan');
const { planStillsFromScript, reconcileStillsBoardItems } = require('../lib/podcasts/stillsScriptPlan');
const { splitSpeech, wordsOf } = require('../lib/podcasts/speechSplit');
const { writeStoryBrief, shotPrompt, mentionsAvoided, STILL_SIZE } = require('../lib/podcasts/stillBriefs');
const { alignCaptions, alignToPauses, mapAlignedWords } = require('../lib/podcasts/captionAlignment');
const { agendaRowLayout } = require('../lib/podcasts/videoCards');
const { IMAGE_ERROR_KINDS } = require('../lib/imageApiErrors');

const STORY = [
  'At Disney’s Hollywood Studios, the Disney Cruise Line display has returned to Walt Disney Presents.',
  'The refreshed exhibit covers newer ships and destinations.',
  'There are detailed ship models and old concept artwork on the walls.',
  'Walt’s early ideas are part of the gallery too.',
  'I think the models are the highlight of the whole room.',
  'It is worth a quick stop on your next visit.',
].join(' ');

const SCRIPT = `=== SEGMENT: open ===
Geno: Welcome to the show. Let's go. Today we look at a cruise display.
=== SEGMENT: story-1 ===
Geno: ${STORY}
=== SEGMENT: close ===
Geno: Thanks for listening.`;

const SOURCES = [{
  title: 'Disney Cruise Line Display Returns to Walt Disney Presents',
  summary: 'A refreshed cruise exhibit with ship models is back at Hollywood Studios.',
  source_kind: 'article',
  included: true,
}];

const SHOTS = [
  { subject: 'detailed cruise ship models', location: "Disney's Hollywood Studios", lighting: 'indoor', prompt: 'Cruise ship models inside a glass museum case.' },
  { subject: 'concept artwork gallery wall', location: "Disney's Hollywood Studios", lighting: 'indoor', prompt: 'Framed concept artwork along a gallery wall.' },
  { subject: 'museum exhibit entrance', location: "Disney's Hollywood Studios", lighting: 'daylight', prompt: 'The entrance to the museum exhibit building.' },
  { subject: 'destination display panels', location: "Disney's Hollywood Studios", lighting: 'indoor', prompt: 'Display panels showing tropical destinations.' },
];

function writer(overrides = {}) {
  const calls = [];
  return {
    calls,
    generateText: async (system, user) => {
      const payload = JSON.parse(user);
      calls.push(payload);
      if (payload.tried) {
        return JSON.stringify({ shots: overrides.alternates || [] });
      }
      if (payload.direction) {
        return JSON.stringify({ shots: [{ subject: 'ship model close-up', location: "Disney's Hollywood Studios", lighting: 'indoor', prompt: 'A close-up of one ship model.' }] });
      }
      return JSON.stringify({
        headline: overrides.headline || 'Cruise Line Display Returns',
        description: 'Ship models and concept art',
        avoid: ['Walt Disney'],
        shots: overrides.shots || SHOTS,
      });
    },
  };
}

let photo;
async function photoBuffer() {
  if (photo) return photo;
  const img = new Jimp({ width: 640, height: 360, color: 0xffffffff });
  img.scan(0, 0, 640, 360, function paint(x, y, idx) {
    this.bitmap.data[idx] = (x * 3) % 256;
    this.bitmap.data[idx + 1] = (y * 5) % 256;
    this.bitmap.data[idx + 2] = (x + y) % 256;
    this.bitmap.data[idx + 3] = 255;
  });
  photo = await img.getBuffer('image/png');
  return photo;
}

async function harness({ aiText = writer(), respond = () => ({ status: 'accepted' }) } = {}) {
  const store = createMemoryStore();
  store.uploadBytes = async (_bucket, storagePath) => `https://example.test/${storagePath}`;
  const show = await store.getShow('florida-buzz-disney');
  const episode = await store.createEpisode(show.id, { title: 'Cruise', slug: 'cruise', script_text: SCRIPT });
  await store.updateEpisode(episode.id, { script_text: SCRIPT });
  const buffer = await photoBuffer();
  const sent = [];
  const sizes = [];
  const pipeline = createVideoPipeline({
    cfg: { artworkBucket: 'podcast-artwork', youtubeImagesPerTopic: 2, youtubeIntroSeconds: 8.3 },
    store,
    supabase: null,
    aiText,
    deps: {
      fetchBuffer: async () => buffer,
      resolveScenePlan: async () => ({
        plan: buildScenePlan({ scriptText: SCRIPT, totalSeconds: 300, sources: SOURCES }),
      }),
      generateImage: async (_prompt, opts) => {
        sizes.push(opts.size);
        return buffer;
      },
      generateValidatedImageResult: async (prompt, context, opts) => {
        sent.push({ prompt, subject: context.subject, review: opts.reviewQuestion });
        const outcome = respond(sent.length, context.subject);
        if (outcome.status !== 'generation_failed') {
          await opts.store(await opts.generate(prompt));
        }
        return outcome;
      },
    },
  });
  return { store, episode: await store.getEpisodeById(episode.id), pipeline, sent, sizes, aiText };
}

const moderation = {
  status: 'generation_failed',
  error: 'moderation_blocked',
  diagnostics: { kind: IMAGE_ERROR_KINDS.OUTPUT_MODERATION, requestId: 'req_block', moderationStage: 'output' },
};

test('speech splits land on sentence boundaries and keep every word', () => {
  const parts = splitSpeech(STORY, 2);
  assert.equal(parts.join(' '), STORY);
  assert.match(parts[0], /[.!?]$/);
  assert.match(parts[1], /^[A-Z]/);
  const uneven = splitSpeech(STORY, 2, [3]);
  assert.ok(wordsOf(uneven[0]).length >= wordsOf(STORY).length * 0.25);
});

test('each still captions only its own portion of the story, in order', () => {
  const plan = buildScenePlan({ scriptText: SCRIPT, totalSeconds: 300, sources: SOURCES });
  const scenes = plan.scenes.filter((scene) => scene.kind === 'topic');
  assert.equal(scenes.length, 2);
  assert.equal(scenes.map((scene) => scene.caption).join(' '), STORY);
  for (const scene of scenes) {
    assert.equal(scene.captionBeats.map((beat) => beat.text).join(' '), scene.caption);
  }
  const total = plan.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0);
  assert.ok(Math.abs(total - 300) < 0.01);
});

test('legacy plans that repeat one passage are split before captioning', () => {
  const stillPlan = planStillsFromScript({ scriptText: SCRIPT, sources: SOURCES });
  stillPlan.stills.forEach((still) => { still.passage = STORY; });
  const plan = buildScenePlan({ scriptText: SCRIPT, totalSeconds: 300, stillPlan });
  const scenes = plan.scenes.filter((scene) => scene.kind === 'topic');
  assert.equal(scenes.map((scene) => scene.caption).join(' '), STORY);
});

test('captions and still cuts follow forced-alignment word times', async () => {
  const segments = parseMarkedSegments(SCRIPT);
  const words = segments.flatMap((segment) => wordsOf(plainSpeech(segment.text)));
  const alignment = await alignCaptions({
    scriptText: SCRIPT,
    audioPath: 'unused.mp3',
    totalSeconds: 10 + words.length,
    bumperSeconds: 10,
    elevenApiKey: 'test',
    alignWords: async () => words.map((text, i) => ({ text, start: 10 + i, end: 10.8 + i })),
  });
  assert.equal(alignment.method, 'forced_alignment');
  const plan = buildScenePlan({
    scriptText: SCRIPT,
    totalSeconds: 10 + words.length,
    bumperSeconds: 10,
    sources: SOURCES,
    segmentDurationsBySlug: alignment.durationsBySlug,
    alignment,
  });
  const [first, second] = plan.scenes.filter((scene) => scene.kind === 'topic');
  assert.ok(Math.abs(first.durationSeconds - wordsOf(first.caption).length) < 0.01);
  assert.ok(Math.abs(second.durationSeconds - wordsOf(second.caption).length) < 0.01);
  let offset = 0;
  for (const beat of first.captionBeats) {
    assert.ok(Math.abs(beat.start - offset) < 0.01);
    offset += wordsOf(beat.text).length;
  }
});

test('caption timing falls back to pauses when alignment is unavailable', async () => {
  const alignment = await alignCaptions({
    scriptText: SCRIPT,
    audioPath: 'unused.mp3',
    totalSeconds: 120,
    bumperSeconds: 8,
    elevenApiKey: 'test',
    alignWords: async () => { throw new Error('down'); },
    findPauses: async () => [{ start: 40, end: 40.5 }],
  });
  assert.equal(alignment.method, 'pauses');
  const times = alignment.segments['story-1'];
  assert.equal(times.length, wordsOf(STORY).length);
  assert.ok(times.every((t, i) => i === 0 || t >= times[i - 1]));

  const words = wordsOf('One two three four. Five six seven eight.');
  const snapped = alignToPauses(words, 0, 10, [{ start: 5.6, end: 6 }]);
  assert.equal(snapped[4], 6);
  assert.equal(mapAlignedWords(words, [{ text: 'nope', start: 0 }]), null);
});

test('caption beats stay within the plate and cover the whole still', () => {
  const beats = captionBeatsFromSpeech(`${STORY} ${STORY}`, 60);
  assert.equal(beats[0].start, 0);
  assert.equal(beats[beats.length - 1].end, 60);
  for (const beat of beats) {
    assert.ok(beat.text.length <= 120);
    assert.ok(beat.end >= beat.start);
  }
});

test('briefs drop shots naming people or characters and use one lighting line', async () => {
  const brief = await writeStoryBrief({
    aiText: writer({ shots: [{ subject: 'Walt Disney portrait', location: 'Hollywood Studios', prompt: 'A portrait.' }, ...SHOTS] }),
    story: STORY,
    sources: SOURCES,
    storyKey: 'k',
  });
  assert.equal(brief.origin, 'writer');
  assert.equal(brief.headline, 'Cruise Line Display Returns');
  for (const shot of brief.shots) {
    const prompt = shotPrompt(shot);
    assert.equal(mentionsAvoided(prompt, brief.avoid), false);
    assert.doesNotMatch(prompt, /Walt Disney/);
    assert.equal((prompt.match(/Natural daylight|Early evening light|Nighttime with|Realistic indoor lighting/g) || []).length, 1);
  }
});

test('the board stores briefs, generates 16:9, and gives siblings different subjects', async () => {
  const h = await harness();
  const board = await h.pipeline.prepareStillsBoard(h.episode, { force: true });
  assert.equal(h.aiText.calls.length, 1);
  assert.deepEqual(board.items.map((item) => item.status), ['ready', 'ready']);
  assert.notEqual(board.items[0].visual_shot.subject, board.items[1].visual_shot.subject);
  assert.ok(h.sizes.every((size) => size === STILL_SIZE));
  for (const call of h.sent) {
    assert.ok(call.review.includes(call.subject));
    assert.doesNotMatch(call.prompt, /I think the models/);
  }
  const item = board.items[0];
  assert.equal(item.label, 'Cruise Line Display Returns');
  assert.equal(item.visual_brief.headline, 'Cruise Line Display Returns');
  assert.equal(item.generation_attempts[0].outcome, 'accepted');

  const planned = planStillsFromScript({ scriptText: SCRIPT, sources: SOURCES });
  const again = reconcileStillsBoardItems(board.items, planned.stills);
  assert.equal(again.items[0].label, 'Cruise Line Display Returns');
  assert.ok(again.items[0].visual_brief);
});

test('a moderation block moves to a different subject from the same story', async () => {
  const h = await harness({ respond: (n) => (n === 1 ? moderation : { status: 'accepted' }) });
  const board = await h.pipeline.prepareStillsBoard(h.episode, { force: true });
  const item = board.items[0];
  assert.equal(item.status, 'ready');
  assert.deepEqual(item.generation_attempts.map((a) => a.outcome), ['output_moderation', 'accepted']);
  assert.notEqual(item.generation_attempts[0].subject, item.generation_attempts[1].subject);
  assert.equal(item.generation_attempts[0].request_id, 'req_block');
  assert.equal(h.sent.filter((call) => call.subject === SHOTS[0].subject).length, 1);
});

test('a relevance rejection retries once with the correction, then switches subject', async () => {
  const h = await harness({
    respond: (n) => (n <= 2 ? { status: 'rejected', correction: 'Show the ship models more clearly' } : { status: 'accepted' }),
  });
  const scene = buildScenePlan({ scriptText: SCRIPT, totalSeconds: 300, sources: SOURCES }).scenes.find((s) => s.kind === 'topic');
  const result = await h.pipeline.buildVerifiedTopicStill(scene, { episode: h.episode, force: true });
  assert.equal(result.ok, true);
  assert.equal(h.sent[0].subject, h.sent[1].subject);
  assert.match(h.sent[1].prompt, /Show the ship models more clearly/);
  assert.notEqual(h.sent[2].subject, h.sent[1].subject);
});

test('retries are bounded and quota errors stop immediately', async () => {
  const scene = buildScenePlan({ scriptText: SCRIPT, totalSeconds: 300, sources: SOURCES }).scenes.find((s) => s.kind === 'topic');
  const always = await harness({ respond: () => ({ status: 'rejected', correction: 'Wrong subject' }) });
  const failed = await always.pipeline.buildVerifiedTopicStill(scene, { episode: always.episode, force: true });
  assert.equal(failed.ok, false);
  assert.equal(always.sent.length, 5);

  const quota = await harness({
    respond: () => ({ status: 'generation_failed', error: 'quota', diagnostics: { kind: IMAGE_ERROR_KINDS.TEMPORARY_API, httpStatus: 429, code: 'insufficient_quota' } }),
  });
  await quota.pipeline.buildVerifiedTopicStill(scene, { episode: quota.episode, force: true });
  assert.equal(quota.sent.length, 1);
});

test('regenerate uses the direction or a new subject and never reuses the old prompt', async () => {
  const h = await harness();
  const board = await h.pipeline.prepareStillsBoard(h.episode, { force: true });
  await h.store.updateEpisode(h.episode.id, { outline_json: { youtube_stills: { status: 'ready_for_review', items: board.items } } });
  const episode = await h.store.getEpisodeById(h.episode.id);

  const blank = await h.pipeline.regenerateStillForReview(episode, 'story-1-0');
  assert.equal(blank.status, 'ready');
  assert.ok(!board.items.some((item) => item.visual_shot.subject === blank.visual_shot.subject));
  assert.doesNotMatch(blank.prompt, /restaurant|buffet/i);

  const directed = await h.pipeline.regenerateStillForReview(episode, 'story-1-0', { direction: 'Close-up of a ship model' });
  assert.match(directed.visual_shot.subject, /^ship model close-up/);
  assert.equal(directed.rejection_note, 'Close-up of a ship model');
  assert.equal(h.aiText.calls.filter((call) => !call.direction && !call.tried).length, 1);
});

test('failures from the earlier prompt design are retried on refresh', async () => {
  const h = await harness();
  const planned = planStillsFromScript({ scriptText: SCRIPT, sources: SOURCES });
  const legacy = planned.stills.map((still) => ({
    id: `${still.segmentSlug}-${still.imageIndex}`,
    segment_slug: still.segmentSlug,
    image_index: still.imageIndex,
    label: 'At Disney’s Hollywood Studios, the Disney',
    subject: 'At Disney’s Hollywood Studios, the Disney',
    passage: STORY,
    status: 'failed',
    error_kind: IMAGE_ERROR_KINDS.INPUT_MODERATION,
  }));
  const board = await h.pipeline.prepareStillsBoard(h.episode, { existingBoard: { items: legacy } });
  assert.ok(board.items.every((item) => item.status === 'ready'));
});

test('menu topics use finished headlines and never the category subtitle', async () => {
  const topics = await planTopicVisuals({ episode: { title: 'Cruise', script_text: SCRIPT }, aiText: writer(), sources: SOURCES });
  const plan = buildScenePlan({ scriptText: SCRIPT, totalSeconds: 300, sources: SOURCES, topicMeta: topics });
  assert.equal(plan.topics[0].title, 'Cruise Line Display Returns');
  assert.equal(plan.topics[0].description, 'Ship models and concept art');

  const fallback = buildScenePlan({ scriptText: SCRIPT, totalSeconds: 300, sources: SOURCES });
  assert.equal(fallback.topics[0].title, SOURCES[0].title);

  const { loadFont } = require('jimp');
  const path = require('path');
  const root = path.resolve(path.dirname(require.resolve('@jimp/plugin-print')), '../..');
  const font = await loadFont(path.join(root, 'fonts/open-sans/open-sans-32-white/open-sans-32-white.fnt'));
  const plain = agendaRowLayout(font, { title: 'Cruise Line Display Returns', description: '', category: 'disney-world-news' });
  assert.equal(plain.blurbLine, '');
  const long = agendaRowLayout(font, { title: SOURCES[0].title, description: 'Ship models' });
  assert.equal(long.titleLines.join(' '), SOURCES[0].title);
  assert.equal(long.blurbLine, '');
  const short = agendaRowLayout(font, { title: 'Cruise Display', description: 'Ship models' });
  assert.equal(short.blurbLine, 'Ship models');
});
