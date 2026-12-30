'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Jimp } = require('jimp');
const stories = require('./fixtures/podcast-stories.json');
const { validateGeneratedImage } = require('../lib/imageValidation');
const { createMemoryStore } = require('../lib/podcasts/memoryStore');
const { recoverStuckPodcastWork } = require('../lib/podcasts/recoverStuck');
const { planStillsFromScript, reconcileStillsBoardItems } = require('../lib/podcasts/stillsScriptPlan');
const {
  REVIEW_CHECKS,
  REVIEW_VERSION,
  fallbackShots,
  mentionsAvoided,
  reviewQuestion,
  shotPrompt,
  shotsForStill,
  writeStoryBrief,
} = require('../lib/podcasts/stillBriefs');
const { completeSubject, isVenueName, subjectProblem } = require('../lib/podcasts/stillSubjects');
const { createVideoPipeline } = require('../lib/podcasts/videoPipeline');
const { buildScenePlan } = require('../lib/podcasts/videoPlan');
const { createYoutubeStillsReview, getStillsBoard } = require('../lib/podcasts/youtubeStillsReview');

const scriptOf = (episode) => [
  '=== SEGMENT: open ===\nGeno: Welcome to the show.',
  ...episode.stories.map((text, i) => `=== SEGMENT: story-${i + 1} ===\nGeno: ${text}`),
  '=== SEGMENT: close ===\nGeno: Thanks for listening.',
].join('\n');
const sourcesOf = (episode) => episode.sources.map((source) => ({ included: true, ...source }));
const planOf = (episode) => planStillsFromScript({ scriptText: scriptOf(episode), sources: sourcesOf(episode) }).stills;
const cardOf = (still) => `${still.segmentSlug}-${still.imageIndex}`;
const passing = Object.fromEntries(Object.keys(REVIEW_CHECKS).map((name) => [name, true]));

const accept = (shows = 'the subject') => ({ acceptable: true, relevanceAcceptable: true, issues: [], correction: '', checks: passing, shows });
const refuse = (failed, shows = 'something else', correction = 'Show the right thing') => ({
  acceptable: false,
  relevanceAcceptable: false,
  issues: [REVIEW_CHECKS[failed]],
  correction,
  checks: { ...passing, [failed]: false },
  shows,
});

let serial = 0;
async function photo() {
  serial += 1;
  const seed = serial;
  const img = new Jimp({ width: 800, height: 450, color: 0xffffffff });
  img.scan(0, 0, 800, 450, function paint(x, y, idx) {
    this.bitmap.data[idx] = (x * 3 + seed * 17) % 256;
    this.bitmap.data[idx + 1] = (y * 5 + seed * 11) % 256;
    this.bitmap.data[idx + 2] = (x + y + seed * 7) % 256;
    this.bitmap.data[idx + 3] = 255;
  });
  return img.getBuffer('image/png');
}

const CRUISE = {
  stories: [stories.dec29.stories[4]],
  sources: stories.dec29.sources.filter((source) => /Cruise Line Display/.test(source.title)),
};

/** A pipeline and board with a fake image model and a scripted reviewer. */
async function studio({ episode: data = CRUISE, review = () => accept(), aiText = null, generate = photo } = {}) {
  const files = new Map();
  const prompts = [];
  const reviews = [];
  const store = createMemoryStore();
  store.uploadBytes = async (_bucket, path, bytes) => {
    files.set(`https://example.test/${path}`, Buffer.from(bytes));
    return `https://example.test/${path}`;
  };
  const script = scriptOf(data);
  const show = await store.getShow('florida-buzz-disney');
  const { id } = await store.createEpisode(show.id, { title: 'Weekly', slug: `weekly-${serial}` });
  await store.updateEpisode(id, { script_text: script });
  const pipeline = createVideoPipeline({
    cfg: { artworkBucket: 'podcast-artwork', youtubeImagesPerTopic: 2 },
    store,
    supabase: null,
    aiText,
    deps: {
      retryDelayMs: 0,
      resolveScenePlan: async () => ({ plan: buildScenePlan({ scriptText: script, totalSeconds: 300, sources: sourcesOf(data) }) }),
      generateImage: async (prompt) => { prompts.push(prompt); return generate(prompts.length); },
      fetchBuffer: async (url) => {
        if (!files.has(url)) throw new Error('Could not download (404)');
        return files.get(url);
      },
      validateGeneratedImage: async (buffer, input) => {
        reviews.push({ buffer, ...input });
        return review(reviews.length, input);
      },
    },
  });
  const board = createYoutubeStillsReview({ cfg: {}, store, videoPipeline: pipeline });
  const read = () => store.getEpisodeById(id);
  const save = async (value) => store.updateEpisode(id, { outline_json: { youtube_stills: value } });
  const items = async () => getStillsBoard(await read()).items;
  return { board, files, id, items, pipeline, prompts, read, reviews, save, store };
}

/** Cards as an older version of the code left them. */
async function olderBoard(s, statuses) {
  const built = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  const items = built.items.map((item, i) => ({ ...item, status: statuses[i], review_version: undefined }));
  await s.save({ status: 'ready_for_review', items });
  s.prompts.length = 0;
  s.reviews.length = 0;
  return items;
}

test('Dec 29 cards use the article the host is talking about', () => {
  const cards = Object.fromEntries(planOf(stories.dec29).map((still) => [cardOf(still), still]));
  const expected = {
    'story-1-0': /^Disney After Hours 2027/,
    'story-1-1': /^Disney After Hours 2027/,
    'story-2-0': /Mobile Orders/,
    'story-2-1': /Mobile Orders/,
    'story-3-0': /Redwood/,
    'story-3-1': /Redwood/,
    'story-4-0': /Simu Liu/,
    'story-4-1': /Simu Liu/,
    'story-5-0': /Cruise Line Display/,
    'story-5-1': /Cruise Line Display/,
    'story-6-0': /Joe Rohde/,
    'story-6-1': /Superdry/,
  };
  assert.deepEqual(Object.keys(cards), Object.keys(expected));
  for (const [id, title] of Object.entries(expected)) {
    assert.match(cards[id].sourceTitle, title, id);
    // The brief writer must be given the same article that names the card.
    assert.match(cards[id].storySources[0].title, title, id);
    assert.doesNotMatch(JSON.stringify(cards[id].storySources), /Dilemma|Coaster Set/i, id);
  }
});

test('a stored brief for the wrong article is dropped, and a matching one is kept', () => {
  const planned = planOf(stories.dec29);
  const still = planned.find((entry) => cardOf(entry) === 'story-1-0');
  const stored = (sourceTitle) => ({
    id: 'story-1-0',
    segment_slug: 'story-1',
    image_index: 0,
    label: still.label,
    subject: still.label,
    status: 'ready',
    public_url: 'https://example.test/a.png',
    visual_brief: { version: 2, story_key: still.briefKey, source_title: sourceTitle, headline: 'Stored', shots: [{ subject: 'x' }] },
  });
  const briefAfter = (title) => reconcileStillsBoardItems([stored(title)], planned).items.find((item) => item.id === 'story-1-0')?.visual_brief;
  assert.ok(!briefAfter('Disney World’s 2027 vs. 2028 Dilemma'));
  assert.equal(briefAfter(still.sourceTitle)?.headline, 'Stored');
});

test('every Dec 25 and Dec 29 card gets a clear subject from its own story', () => {
  for (const episode of [stories.dec25, stories.dec29]) {
    const planned = planOf(episode);
    assert.equal(planned.length, episode.stories.length * 2);
    const used = new Map();
    for (const still of planned) {
      const id = cardOf(still);
      const shots = fallbackShots({
        story: still.story,
        sources: still.storySources,
        headline: still.label,
        passages: still.briefPassages,
      });
      const shot = shotsForStill({ shots }, still.shotIndex ?? still.imageIndex)[0];
      assert.ok(shot, id);
      for (const each of shots) {
        assert.equal(subjectProblem(each.subject), '', `${id}: ${each.subject}`);
        assert.ok(each.subject.split(' ').length > 1, `${id}: ${each.subject}`);
        assert.equal(mentionsAvoided(shotPrompt(each), ['Simu Liu', 'Joe Rohde']), false, `${id}: ${each.subject}`);
      }
      assert.notEqual(used.get(still.segmentSlug), shot.subject, `${id} repeats its sibling`);
      used.set(still.segmentSlug, shot.subject);
    }
  }
});

test('venues, rides and shows named after people or characters count as places', () => {
  for (const name of [
    'Walt Disney Presents', "Walt Disney's Carousel of Progress", 'Cinderella Castle', "Tiana's Bayou Adventure",
    "Mickey & Minnie's Runaway Railway", 'Mickey’s PhilharMagic', "Peter Pan's Flight", 'Enchanted Tales with Belle',
    "Chef Mickey's", "Oga's Cantina", "Gaston's Tavern", "Mickey's Not-So-Scary Halloween Party",
    'The Seas with Nemo & Friends', "Moana's Island Market",
  ]) {
    assert.equal(mentionsAvoided(`ride entrance at ${name}`, ['Walt Disney', 'Mickey', 'Tiana', 'Gaston']), false, name);
  }
  assert.equal(isVenueName('Walt Disney Presents'), true);
  for (const text of ['a portrait of Walt Disney', 'Mickey Mouse waving', 'a Darth Vader carving', 'Tiana singing on stage']) {
    assert.equal(mentionsAvoided(text), true, text);
  }
  // Naming the venue to the image model would invite a portrait, so it is described instead.
  assert.doesNotMatch(shotPrompt({ subject: 'ship models', location: 'Walt Disney Presents', lighting: 'indoor', prompt: 'x' }), /Walt/);
});

test('vague subjects gain the story object or are refused', () => {
  const evidence = `${CRUISE.sources[0].title}. ${CRUISE.stories[0]}`;
  for (const word of ['ships', 'models', 'attractions', 'display', 'merchandise']) {
    assert.notEqual(subjectProblem(word), '', word);
    const full = completeSubject(word, 'Disney Cruise Line Display', evidence);
    assert.ok(full === '' || /Cruise Line/.test(full), `${word} -> ${full}`);
  }
  assert.equal(completeSubject('ships', '', evidence), '');
  assert.equal(completeSubject('attractions', 'Disney Cruise Line Display', evidence), '');
});

test('the Dec 29 cruise story keeps its shots when the writer names Walt Disney Presents', async () => {
  const still = planOf(stories.dec29).find((entry) => cardOf(entry) === 'story-5-0');
  const aiText = {
    generateText: async () => JSON.stringify({
      headline: 'Cruise Line Display Returns',
      description: 'Ship models return',
      topic: 'Disney Cruise Line display',
      avoid: ['Walt Disney'],
      shots: [
        { passage: 0, subject: 'cruise ship scale models in a glass case', location: 'Walt Disney Presents', lighting: 'indoor', prompt: 'Ship models at Walt Disney Presents.' },
        { passage: 1, subject: 'cruise concept drawings on a gallery wall', location: 'Walt Disney Presents', lighting: 'indoor', prompt: 'Framed drawings at Walt Disney Presents.' },
        { passage: 0, subject: 'ships', location: 'Walt Disney Presents', lighting: 'indoor', prompt: 'Ships.' },
        { passage: 1, subject: 'Walt Disney portrait', location: 'Walt Disney Presents', lighting: 'indoor', prompt: 'A portrait of Walt Disney.' },
      ],
    }),
  };
  const brief = await writeStoryBrief({ aiText, story: still.story, sources: still.storySources, storyKey: 'k', passages: still.briefPassages });
  assert.equal(brief.origin, 'writer');
  assert.match(shotsForStill(brief, 0)[0].subject, /ship scale models/);
  assert.match(shotsForStill(brief, 1)[0].subject, /concept drawings/);
  assert.ok(brief.shots.every((shot) => shot.subject.toLowerCase() !== 'ships' && !/portrait/.test(shot.subject)));
  assert.ok(brief.dropped.some((row) => /portrait/.test(row.subject)));
});

test('the reviewer sees the headline, this passage, the subject, the place and the other picture', async () => {
  const s = await studio();
  const board = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  assert.deepEqual(board.items.map((item) => item.status), ['ready', 'ready']);
  assert.ok(board.items.every((item) => item.review_version === REVIEW_VERSION && item.review_shows));
  const [first, second] = s.reviews;
  for (const [i, call] of [first, second].entries()) {
    const item = board.items[i];
    assert.deepEqual(call.reviewChecks, REVIEW_CHECKS);
    assert.ok(call.reviewQuestion.includes(`Story headline: ${item.visual_brief.headline}`));
    assert.ok(call.reviewQuestion.includes(item.passage.slice(0, 80)));
    assert.ok(call.reviewQuestion.includes(`Required subject: ${item.visual_shot.subject}`));
    assert.ok(call.reviewQuestion.includes(`Location: ${item.visual_shot.location}`));
  }
  assert.equal(first.compareImages.length, 0);
  assert.equal(second.compareImages.length, 1);
  assert.ok(second.reviewQuestion.includes(board.items[0].visual_shot.subject));
  assert.match(reviewQuestion({ subject: 'a', location: 'b' }), /not_duplicate is true/);
});

test('any failed check rejects even when the overall answer says accept', async (t) => {
  const { OPENAI_API_KEY: key } = process.env;
  const { fetch: realFetch } = global;
  t.after(() => {
    global.fetch = realFetch;
    if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key;
  });
  process.env.OPENAI_API_KEY = 'test';
  let answer;
  let sent;
  global.fetch = async (_url, options) => {
    sent = JSON.parse(options.body);
    const text = JSON.stringify(answer);
    return new Response(JSON.stringify({ status: 'completed', output_text: text, output: [{ type: 'message', content: [{ type: 'output_text', text }] }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const image = await photo();
  const base = { acceptable: true, relevance_acceptable: true, issues: [], correction: '' };

  for (const name of Object.keys(REVIEW_CHECKS)) {
    answer = { ...base, shows: 'spaceships', checks: { ...passing, [name]: false } };
    const result = await validateGeneratedImage(image, { title: 't', reviewChecks: REVIEW_CHECKS, compareImages: [image] });
    assert.equal(result.acceptable, false, name);
    assert.ok(result.issues.includes(REVIEW_CHECKS[name]));
    assert.ok(result.correction);
  }
  assert.equal(sent.input[sent.input.length - 1].content.filter((part) => part.type === 'input_image').length, 2);

  answer = { ...base, shows: 'x', checks: {} };
  await assert.rejects(validateGeneratedImage(image, { title: 't', reviewChecks: REVIEW_CHECKS }), /skipped a required check/);

  // Article images keep their own review format.
  answer = base;
  const article = await validateGeneratedImage(image, { title: 't' });
  assert.equal(article.acceptable, true);
  assert.equal('checks' in article, false);
  assert.equal('checks' in sent.text.format.schema.properties, false);
  assert.equal(sent.max_output_tokens, 2000);
});

test('a wrong-story or repeated picture moves to another subject, and a wrong place gets a close view', async () => {
  for (const failed of ['matches_story', 'matches_passage', 'not_duplicate']) {
    const s = await studio({ review: (n) => (n === 1 ? refuse(failed) : accept()) });
    const [card] = (await s.pipeline.prepareStillsBoard(await s.read(), { force: true })).items;
    assert.equal(card.status, 'ready');
    assert.deepEqual(card.generation_attempts[0].failed_checks, [failed]);
    assert.notEqual(card.generation_attempts[0].subject, card.generation_attempts[1].subject);
    assert.doesNotMatch(card.generation_attempts[1].subject, /^close-up/);
  }
  const s = await studio({ review: (n) => (n === 1 ? refuse('right_place') : accept()) });
  const [card] = (await s.pipeline.prepareStillsBoard(await s.read(), { force: true })).items;
  assert.equal(card.generation_attempts[1].subject, `close-up of ${card.generation_attempts[0].subject}`);
});

test('when every attempt is rejected the closest try is shown as not ready, never as an empty or ready card', async () => {
  let s;
  let board;
  for (const failed of ['shows_subject', 'matches_story']) {
    s = await studio({ review: () => refuse(failed, 'silver spaceships') });
    board = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
    assert.equal(board.failedCount, 2);
    for (const item of board.items) {
      assert.equal(item.status, 'rejected');
      assert.ok(s.files.has(item.public_url));
      assert.equal(item.source, 'needs_check');
      assert.ok(item.review_note.startsWith('No attempt passed') && item.review_note.includes(REVIEW_CHECKS[failed]));
      assert.equal(item.review_shows, 'silver spaceships');
      assert.ok(item.generation_attempts.length <= 5);
    }
    // Redrawing can fix an unclear subject, so those use every attempt. A wrong story cannot be redrawn.
    if (failed === 'shows_subject') assert.equal(board.items[0].generation_attempts.length, 5);
  }
  await s.save({ status: 'ready_for_review', items: board.items });
  await assert.rejects(s.board.approveAllStills(await s.read()), /did not pass the picture check/);
  await assert.rejects(s.board.approveStillsBulk(await s.read(), [board.items[0].id]), /did not pass the picture check/);
  await s.board.approveStill(await s.read(), board.items[0].id);
  assert.equal((await s.items())[0].status, 'approved');
});

test('a card has no picture only when no picture was ever made', async () => {
  const s = await studio({ generate: async () => { throw new Error('image service down'); } });
  const board = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  assert.ok(board.items.every((item) => item.status === 'failed' && !item.public_url));
});

test('a failed redo keeps the earlier picture and leaves the other card alone', async () => {
  const s = await studio({ review: () => accept() });
  const built = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  await s.save({ status: 'ready_for_review', items: built.items.map((item, i) => ({ ...item, status: i ? 'approved' : 'ready' })) });
  const before = await s.items();
  s.pipeline.regenerateStillForReview = async () => { throw new Error('crashed'); };
  await s.board.rejectStillsBulk(await s.read(), [before[0].id]);
  const [redone, other] = await s.items();
  assert.equal(redone.status, 'rejected');
  assert.equal(redone.public_url, before[0].public_url);
  assert.deepEqual(other, before[1]);
});

test('a forced redo that finds nothing better keeps an approved card approved', async () => {
  let ok = true;
  const s = await studio({ review: () => (ok ? accept() : refuse('shows_subject')) });
  const built = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  const items = built.items.map((item) => ({ ...item, status: 'approved' }));
  ok = false;
  const again = await s.pipeline.prepareStillsBoard(await s.read(), { force: true, existingBoard: { items } });
  assert.deepEqual(again.items.map((item) => item.status), ['approved', 'approved']);
  assert.deepEqual(again.items.map((item) => item.public_url), items.map((item) => item.public_url));
});

test('older ready pictures can be checked without making images or touching approved cards', async () => {
  const s = await studio({ review: () => accept() });
  const before = await olderBoard(s, ['ready', 'approved']);
  const { result } = await s.board.recheckOlderStills(await s.read());
  assert.deepEqual(result, { checked: 1, passed: 1, rejected: 0, unavailable: 0 });
  assert.equal(s.prompts.length, 0);
  assert.equal(s.reviews.length, 1);
  const after = await s.items();
  assert.equal(after[0].status, 'ready');
  assert.equal(after[0].review_version, REVIEW_VERSION);
  assert.equal(after[0].public_url, before[0].public_url);
  assert.equal(after[1].status, 'approved');
  assert.equal(after[1].review_version, undefined);
  // Nothing is left to check, so a second press costs nothing.
  await s.board.recheckOlderStills(await s.read());
  assert.equal(s.reviews.length, 1);
});

test('an older picture that shows the wrong thing stops being ready, and an unfinished check changes nothing', async () => {
  let verdict = () => accept();
  const s = await studio({ review: () => verdict() });
  const before = await olderBoard(s, ['ready', 'ready']);
  verdict = () => { throw new Error('reviewer offline'); };
  const offline = await s.board.recheckOlderStills(await s.read());
  assert.equal(offline.result.unavailable, 2);
  assert.deepEqual((await s.items()).map((item) => item.status), ['ready', 'ready']);
  assert.match(getStillsBoard(await s.read()).last_error, /could not be checked/);

  verdict = () => refuse('matches_story', 'silver spaceships');
  const { result } = await s.board.recheckOlderStills(await s.read());
  assert.equal(result.rejected, 2);
  const after = await s.items();
  assert.deepEqual(after.map((item) => item.status), ['rejected', 'rejected']);
  assert.deepEqual(after.map((item) => item.public_url), before.map((item) => item.public_url));
  assert.match(after[0].review_note, /does not look like this story/);
});

test('one story failing does not stop the others or lose finished cards', async () => {
  const s = await studio({
    episode: stories.dec29,
    generate: async () => photo(),
    review: (_n, input) => {
      if (/Mobile Orders/.test(input.reviewQuestion.split('\n')[0])) throw new Error('reviewer offline');
      return accept();
    },
  });
  const board = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  assert.equal(board.items.length, 12);
  for (const item of board.items) {
    assert.equal(item.status, item.segment_slug === 'story-2' ? 'rejected' : 'ready', item.id);
  }
});

test('cards stuck by an interrupted redo are released with their picture', async () => {
  const s = await studio();
  const picture = 'https://example.test/kept.png';
  const old = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  for (const status of ['generating', 'ready_for_review']) {
    await s.save({
      status,
      updated_at: old,
      items: [
        { id: 'a', status: 'regenerating', public_url: picture },
        { id: 'b', status: 'regenerating' },
        { id: 'c', status: 'approved', public_url: picture },
      ],
    });
    await recoverStuckPodcastWork(s.store, { showSlug: 'florida-buzz-disney' });
    const items = await s.items();
    assert.deepEqual(items.map((item) => item.status), ['rejected', 'failed', 'approved'], status);
    assert.equal(items[0].public_url, picture);
  }
});

test('a crash part way through a redo keeps every card and approvals made meanwhile', async () => {
  const s = await studio();
  const built = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  await s.save({ status: 'ready_for_review', items: built.items.map((item) => ({ ...item, status: 'ready' })) });
  const before = await s.items();
  const real = s.pipeline.prepareStillsBoard;
  s.pipeline.prepareStillsBoard = async (_episode, options) => {
    const board = getStillsBoard(await s.read());
    await s.save({ ...board, items: board.items.map((item, i) => (i === 0 ? { ...item, status: 'approved' } : item)) });
    await options.onProgress({ items: [{ ...before[0], public_url: 'https://example.test/new.png' }], failedCount: 0 });
    throw new Error('process died');
  };
  await s.board.prepareStillsForReview(await s.read(), { force: true }).catch(() => {});
  s.pipeline.prepareStillsBoard = real;
  const after = await s.items();
  assert.equal(after.length, 2);
  assert.equal(after[0].status, 'approved');
  assert.deepEqual(after.map((item) => item.public_url), before.map((item) => item.public_url));
});

test('correcting a wrong title keeps the approved picture on an existing board', () => {
  const planned = planOf(stories.dec29);
  const wrong = { 'story-1-0': 'Disney World’s 2027 vs. 2028 Dilemma: What’s Confirmed', 'story-6-0': 'Spaceship Earth Coaster Set Arrives at Disney Springs' };
  const existing = planned.map((still) => {
    const title = wrong[cardOf(still)] || still.sourceTitle;
    return {
      id: cardOf(still), segment_slug: still.segmentSlug, image_index: still.imageIndex, passage: still.passage,
      label: title, subject: title, plan_label: title, source_title: title, story_key: 'older', status: 'approved', public_url: `u/${cardOf(still)}`,
    };
  });
  const { items, removed } = reconcileStillsBoardItems(existing, planned);
  assert.equal(removed.length, 0);
  assert.ok(items.every((item) => item.status === 'approved' && item.public_url === `u/${item.id}`));
  assert.match(items.find((item) => item.id === 'story-1-0').label, /After Hours/);
  assert.match(items.find((item) => item.id === 'story-6-0').label, /Joe Rohde/);
});
