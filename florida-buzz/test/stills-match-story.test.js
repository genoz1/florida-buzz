'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Jimp } = require('jimp');
const { articles } = require('./fixtures/podcast-articles.json');
const liveRun = require('./fixtures/stills-live-run.json');
const liveRun2 = require('./fixtures/stills-live-run-2.json');
const liveRun3 = require('./fixtures/stills-live-run-3.json');
const liveRun4 = require('./fixtures/stills-live-run-4.json');
const replay = require('./fixtures/stills-replay.json');
const stories = require('./fixtures/podcast-stories.json');
const { validateGeneratedImage } = require('../lib/imageValidation');
const { createMemoryStore } = require('../lib/podcasts/memoryStore');
const { recoverStuckPodcastWork } = require('../lib/podcasts/recoverStuck');
const { planStillsFromScript, reconcileStillsBoardItems } = require('../lib/podcasts/stillsScriptPlan');
const {
  REVIEW_CHECKS,
  REVIEW_VERSION,
  STILL_REVIEW_INSTRUCTIONS,
  STILL_STYLE,
  fallbackShots,
  mentionsAvoided,
  reviewQuestion,
  settingShots,
  shotPrompt,
  shotsForStill,
  writeAlternateShots,
  writeStoryBrief,
} = require('../lib/podcasts/stillBriefs');
const { plainArticleText, withArticleText } = require('../lib/podcasts/stillArticles');
const {
  closedLook, closestPictures, dependsOnText, fitsShownCharacters, hintsAtCharacter, isAboutOrdering, isIncidentalMark, isShapeless,
  isUnknownBuilding, knownLook, layoutOf, quotedFact, repeatLevel, repeatsHeldPhone, repeatsScene, showsOrder, showsUnknownBuilding,
  wantsCharacter, withClearShape, withoutCharacterWord, withoutInventedEra, withoutInventedLook, withoutTextRequests,
} = require('../lib/podcasts/stillRules');
const { charactersIn, completeSubject, isPlaceOrBrand, isVenueName, subjectProblem } = require('../lib/podcasts/stillSubjects');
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
async function studio({ episode: data = CRUISE, review = (_n, input) => accept(input.subject), aiText = null, generate = photo } = {}) {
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

test('a wrong-story or repeated picture moves to another subject, and a wrong place gets a simple view', async () => {
  for (const failed of ['matches_story', 'matches_passage', 'not_duplicate']) {
    const s = await studio({ review: (n) => (n === 1 ? refuse(failed) : accept()) });
    const [card] = (await s.pipeline.prepareStillsBoard(await s.read(), { force: true })).items;
    assert.equal(card.status, 'ready');
    assert.deepEqual(card.generation_attempts[0].failed_checks, [failed]);
    assert.notEqual(card.generation_attempts[0].subject, card.generation_attempts[1].subject);
    assert.doesNotMatch(card.generation_attempts[1].subject, /^simple view/);
  }
  const s = await studio({ review: (n) => (n === 1 ? refuse('right_place') : accept()) });
  const [card] = (await s.pipeline.prepareStillsBoard(await s.read(), { force: true })).items;
  assert.equal(card.generation_attempts[1].subject, `simple view of ${card.generation_attempts[0].subject}`);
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

/** Dec 29 with the published article text, as production loads it. */
const DEC29 = {
  stories: stories.dec29.stories,
  sources: stories.dec29.sources.map((source) => ({ ...source, article_text: articles[source.title]?.text })),
};
const recordedBrief = (payload) => {
  const about = payload.sources.map((source) => source.title).join(' ');
  const key = [[/After Hours/, 'story-1'], [/Mobile Orders/, 'story-2'], [/Redwood/, 'story-3'], [/Simu Liu/, 'story-4'], [/Cruise/, 'story-5'], [/Rohde/, 'story-6-0'], [/Superdry/, 'story-6-1']]
    .find(([re]) => re.test(about))[1];
  return liveRun.briefs[key];
};
/** The brief writer as it answered in the real run, plus plain alternatives when asked for more. */
const recordedWriter = (asked = []) => ({
  generateText: async (_system, user) => {
    const payload = JSON.parse(user);
    asked.push(payload);
    const brief = recordedBrief(payload);
    if (!payload.tried) return JSON.stringify({ ...brief, description: '' });
    return JSON.stringify({
      avoid: [],
      shots: [
        { passage: 0, subject: 'resort restaurant tray with a wrapped mobile order meal', location: 'Disney World Resort', lighting: 'indoor', prompt: 'A tray with one meal.', place: '', facts: '' },
        { passage: 0, subject: 'smartphone beside a mobile order tray', location: 'Disney World Resort', lighting: 'indoor', prompt: 'A phone.', place: '', facts: '' },
      ],
    });
  },
});
const finalOf = (id) => liveRun.cards.find((card) => card.id === id);

test('the recorded subjects are reordered so no card repeats a layout, shows a second phone, or needs a sixth attempt', async () => {
  const asked = [];
  // The image service refuses what it refused in the real run: subjects that ask for characters.
  const refused = () => Object.assign(new Error('blocked'), { status: 400, code: 'moderation_blocked', type: 'image_generation_user_error' });
  let s;
  s = await studio({
    episode: DEC29,
    aiText: recordedWriter(asked),
    generate: async () => {
      if (/character/i.test(s.prompts[s.prompts.length - 1].split('\n').slice(0, 2).join(' '))) throw refused();
      return photo();
    },
  });
  const { items, failedCount } = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  assert.equal(items.length, 12);
  assert.equal(failedCount, 0);
  assert.equal(s.prompts.length, 12, 'no attempt is wasted on a refused subject');
  const seen = [];
  for (const item of items) {
    const { subject } = item.visual_shot;
    assert.equal(dependsOnText(subject), item.id === 'story-2-1', `${item.id}: ${subject}`);
    assert.doesNotMatch(subject, /character|vintage|archival|knot and rough/i, item.id);
    assert.ok(repeatLevel({ subject }, seen.map((row) => ({ ...row, sameStory: row.segment === item.segment_slug }))) < 2, `${item.id}: ${subject}`);
    seen.push({ subject, segment: item.segment_slug });
  }
  // Every shot planned for this passage was a phone. The one in use at the counter shows the ordering, and it is the only phone.
  assert.equal(items.find((item) => item.id === 'story-2-1').visual_shot.subject, 'guest hand using a smartphone beside a resort hotel dining pickup counter');
  const later = asked[asked.length - 1];
  assert.ok(later.other_pictures.length >= 8, 'the writer is told what the episode already shows');
});

test('every card still finishes when the stricter reviewer turns down the first two pictures', async () => {
  const counts = new Map();
  const s = await studio({
    episode: DEC29,
    aiText: recordedWriter(),
    review: (_n, input) => {
      const card = input.slug;
      counts.set(card, (counts.get(card) || 0) + 1);
      if (counts.get(card) === 1) return refuse('true_to_article');
      if (counts.get(card) === 2) return refuse('not_duplicate');
      return accept(input.subject);
    },
  });
  const { items } = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  assert.deepEqual(items.map((item) => item.status), items.map(() => 'ready'));
  assert.ok(items.every((item) => item.generation_attempts.length <= 5));
});

test('refused subjects lead to a different object, and the last attempt is still used', async () => {
  const asked = [];
  let n = 0;
  const s = await studio({
    episode: { stories: [DEC29.stories[2]], sources: DEC29.sources.filter((source) => /Redwood/.test(source.title)) },
    aiText: {
      generateText: async (_system, user) => {
        const payload = JSON.parse(user);
        asked.push(payload);
        return JSON.stringify(payload.tried ? { shots: [] } : { ...liveRun.briefs['story-3'], description: '' });
      },
    },
    generate: async () => {
      n += 1;
      if (n <= 4) throw Object.assign(new Error('blocked'), { status: 400, code: 'moderation_blocked', type: 'image_generation_user_error' });
      return photo();
    },
  });
  const [card] = (await s.pipeline.prepareStillsBoard(await s.read(), { force: true })).items;
  assert.equal(card.status, 'ready');
  const subjects = card.generation_attempts.map((attempt) => attempt.subject);
  assert.equal(subjects.length, 5);
  assert.equal(new Set(subjects).size, 5, 'a refused subject is never sent again');
  assert.match(subjects[4], /^simple view of /);
  assert.equal(asked.find((payload) => payload.tried).refused.length, 2);
});

test('a second hand holding a phone is rejected from the reviewer\'s own description, and good pictures are not', async () => {
  const shows = (id) => finalOf(id).shows;
  assert.equal(repeatsHeldPhone(shows('story-2-1'), [{ subject: 'x', shows: shows('story-2-0') }]), true);
  assert.equal(repeatsHeldPhone(shows('story-2-0'), [{ subject: 'x', shows: shows('story-1-0') }]), false);
  for (const card of liveRun.cards.filter((row) => row.verdict === 'matches')) {
    const others = liveRun.cards.filter((row) => row !== card && row.verdict === 'matches');
    assert.equal(repeatsHeldPhone(card.shows, others), false, card.id);
  }
  // Across stories, even when the reviewer answers that nothing repeats.
  const phone = 'A hand holding a smartphone beside a counter.';
  const s = await studio({
    episode: { stories: DEC29.stories.slice(0, 2), sources: DEC29.sources },
    review: (n) => (n === 1 || n === 3 ? accept(phone) : accept('A counter with bags.')),
  });
  const { items } = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  assert.deepEqual(items[2].generation_attempts[0].failed_checks, ['not_duplicate']);
  assert.notEqual(items[2].generation_attempts[1].subject, items[2].generation_attempts[0].subject);
  assert.ok(items.every((item) => item.status === 'ready'));
});

test('the reviewer compares with the closest pictures of other stories, and an unreadable one never stops the work', async () => {
  const others = [
    { subject: 'large blue globe with ship routes', shows: '' },
    { subject: 'cruise ship scale models in a glass display case', shows: '' },
    { subject: 'candle choir on a stage', shows: '' },
  ];
  assert.deepEqual(closestPictures({ subject: 'white cruise ship models in a glass case' }, others).map((row) => row.subject), [others[1].subject]);
  const asked = reviewQuestion({ subject: 'a', location: 'b' }, { siblings: ['same story'], others: ['other story'] });
  assert.match(asked, /1 for this same story \(same story\)\n- 1 for other stories \(other story\)/);

  const s = await studio({ episode: DEC29 });
  const built = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  await s.save({ status: 'ready_for_review', items: built.items });
  s.files.delete(built.items[0].public_url);
  const redone = await s.pipeline.regenerateStillForReview(await s.read(), 'story-5-0');
  assert.equal(redone.status, 'ready');
});

test('layouts and repeats are judged by object and arrangement', () => {
  assert.equal(layoutOf('hand holding a smartphone beside a pickup counter'), 'phone');
  assert.equal(layoutOf('brochures under museum glass'), 'display case');
  const used = [{ subject: 'cruise ship models in a glass display case', sameStory: true }];
  assert.equal(repeatLevel({ subject: 'cruise ship brochures under museum glass' }, used), 2);
  assert.equal(repeatLevel({ subject: 'cruise destination globe' }, used), 0);
  const models = { subject: 'small cruise ship model beside a modern cruise ship model', story: 'Disney Cruise Line exhibit' };
  assert.equal(repeatLevel(models, used), 1, 'the same object counts without the same case');
  assert.equal(repeatLevel({ ...models, subject: 'cruise line timeline with ship photographs' }, used), 0);
  assert.equal(repeatLevel(models, [{ ...used[0], sameStory: false }]), 0);
  assert.equal(repeatLevel({ subject: 'redwood carvings in a glass display case' }, [{ ...used[0], sameStory: false }]), 0);
});

test('subjects never ask for characters, readable words, tight crops or an invented age', async () => {
  assert.equal(withoutCharacterWord('painted salvaged redwood character sculpture'), 'painted salvaged redwood sculpture');
  assert.equal(withoutCharacterWord('Show no character imagery.'), 'Show no character imagery.');
  assert.equal(withoutTextRequests('A clear board. The screen should show generic blocks and times only, with no readable text.'), 'A clear board.');
  assert.equal(withoutTextRequests('A counter with bags. No readable text or prices.'), 'A counter with bags. No readable text or prices.');
  assert.equal(withoutInventedEra('a vintage cruise brochure from the 1930s'), 'a cruise brochure');
  assert.equal(withoutInventedEra('a vintage cruise brochure', 'The vintage posters returned.'), 'a vintage cruise brochure');

  for (const still of planOf(DEC29)) {
    const brief = await writeStoryBrief({ aiText: recordedWriter(), story: still.story, sources: still.storySources, storyKey: 'k', passages: still.briefPassages });
    for (const shot of brief.shots) {
      const prompt = shotPrompt(shot).replace(STILL_STYLE, '');
      assert.doesNotMatch(`${shot.subject} ${shot.story}`, /character|vintage|archival|historic|close-up/i);
      assert.doesNotMatch(prompt, /times only|extreme|vintage|turn-of-the-century/i);
    }
  }
});

test('the article supplies the look of a story, word for word, and is never made up', async () => {
  const still = planOf(DEC29).find((entry) => cardOf(entry) === 'story-5-1');
  assert.match(still.storySources[0].article, /original vessels, the Disney Magic and Disney Wonder/);
  const article = still.storySources[0].article;
  const shot = (facts) => ({ passage: 1, subject: 'cruise ship photographs on a gallery wall', location: 'Walt Disney Presents', lighting: 'indoor', prompt: 'Framed photographs.', place: '', facts });
  const write = async (facts, sources = still.storySources) => (await writeStoryBrief({
    aiText: { generateText: async () => JSON.stringify({ headline: 'Cruise Display Returns', description: '', topic: 'cruise display', avoid: [], shots: [shot(facts), { ...shot(facts), passage: 0, subject: 'cruise ship models in a glass case' }] }) },
    story: still.story, sources, storyKey: 'k', passages: still.briefPassages,
  })).shots[0].facts;
  assert.equal(await write('aboard the newer Wish-class ships'), 'aboard the newer Wish-class ships');
  const replaced = await write('1930s ocean liners with navy hulls');
  assert.ok(replaced && article.includes(replaced), replaced);
  assert.equal(await write('1930s ocean liners', [{ title: still.sourceTitle, summary: '' }]), undefined);
  assert.equal(quotedFact('priced at $34.99 at the park', articles[Object.keys(articles).find((t) => /Rohde/.test(t))].text), '');

  const s = await studio({ episode: { stories: [DEC29.stories[4]], sources: DEC29.sources } });
  await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  assert.match(s.reviews[0].reviewQuestion, /From the news article behind this story: ".*original vessels/);
  assert.ok(s.prompts.every((prompt) => /True details from the news article: .*original vessels|present-day/.test(prompt)));
});

test('article text is loaded by its link, cleaned, and optional', async () => {
  assert.equal(plainArticleText('<p>Ships &amp; more&#8217;s</p><script>x()</script> Join the Buzz What next?'), 'Ships & more’s');
  const source = { source_kind: 'article', title: 'A', url: 'https://thefloridabuzz.com/article/a-story' };
  const buzz = { source_kind: 'buzz_board', title: 'Q?', url: 'https://thefloridabuzz.com/buzz/q' };
  let asked;
  const db = (result) => ({ from: () => ({ select: () => ({ in: async (_column, slugs) => { asked = slugs; return result; } }) }) });
  const loaded = await withArticleText(db({ data: [{ slug: 'a-story', body_html: '<p>Body</p>' }] }), [source, buzz]);
  assert.deepEqual(asked, ['a-story']);
  assert.equal(loaded[0].article_text, 'Body');
  assert.deepEqual(loaded[1], buzz);
  assert.deepEqual(await withArticleText(db({ error: { message: 'offline' } }), [source]), [source]);
  assert.deepEqual(await withArticleText(null, [source]), [source]);
});

test('closed and empty places are described by what a camera can see', () => {
  const shop = closedLook('closed clothing storefront');
  for (const detail of [/lights are off/, /doors are shut/, /shelves are bare/, /blank sheet of white paper/]) assert.match(shop, detail);
  assert.match(closedLook('closed resort restaurant'), /Chairs are stacked/);
  assert.match(closedLook('closed ride entrance'), /gate or barrier/);
  assert.equal(closedLook('empty Candlelight Processional stage after the performance'), '');
  assert.equal(closedLook('enclosed glass display case'), '');
});

test('nothing the prompts ask for is something the reviewer must reject', () => {
  for (const episode of [stories.dec25, stories.dec29, DEC29]) {
    for (const still of planOf(episode)) {
      for (const shot of fallbackShots({ story: still.story, sources: still.storySources, headline: still.label, passages: still.briefPassages })) {
        assert.equal(dependsOnText(shot.subject), false, shot.subject);
        assert.equal(withoutTextRequests(shot.prompt), shot.prompt);
        assert.doesNotMatch(shot.subject, /\bcharacters?\b/i);
      }
    }
  }
  for (const rule of [/bulb that sticks out below a ship's bow/, /blank sheet of paper .* is not readable text/, /Never reject a picture for not showing one either/, /A choir on a stage repeats an orchestra on a stage/, /an emblem on a ship's funnel/, /whole finished item/, /hand holding a phone repeats/, /History means the period the article describes/]) {
    assert.match(STILL_REVIEW_INSTRUCTIONS, rule);
  }
});

test('new subjects requested after a refusal say what was refused and leave out screens', async () => {
  const asked = [];
  const shots = await writeAlternateShots({
    aiText: recordedWriter(asked), brief: { topic: 'resort mobile order pickup', shots: [] },
    story: DEC29.stories[1], sources: [{ title: 'Mobile Orders' }], tried: ['a'], blocked: ['b'], used: [{ subject: 'c' }],
  });
  assert.deepEqual([asked[0].refused, asked[0].other_pictures], [['b'], ['c']]);
  assert.ok(shots.length && shots.every((shot) => !dependsOnText(shot.subject)));
});

const run2 = (card, final = true) => liveRun2.reviews.find((row) => row.card === card && row.final === final);
const REVIEWS2 = liveRun2.reviews.filter((row) => row.final);
/** The writer as it answered in the second run. `more` answers a request for other shots. */
const secondWriter = ({ asked = [], more = () => [], change = (brief) => brief } = {}) => ({
  generateText: async (_system, user) => {
    const payload = JSON.parse(user);
    asked.push(payload);
    const about = payload.sources.map((source) => source.title).join(' ');
    const key = [[/After Hours/, 'story-1'], [/Mobile Orders/, 'story-2'], [/Redwood/, 'story-3'], [/Simu Liu/, 'story-4'], [/Cruise/, 'story-5'], [/Rohde/, 'story-6-0'], [/Superdry/, 'story-6-1']]
      .find(([re]) => re.test(about))[1];
    const extra = payload.tried || payload.needs_shots_for_passages ? more(payload) : null;
    return JSON.stringify(extra ? { ...liveRun2.briefs[key], avoid: [], shots: extra } : change(liveRun2.briefs[key], key));
  },
});
const redwood = { stories: [DEC29.stories[2]], sources: DEC29.sources.filter((source) => /Redwood/.test(source.title)) };
const blockedError = () => Object.assign(new Error('blocked'), { status: 400, code: 'moderation_blocked', type: 'image_generation_user_error' });
const wooden = (passage, subject) => ({ passage, moment: '', subject, location: 'Disney Springs', lighting: 'indoor', prompt: `A gallery photograph of ${subject}.`, place: '', facts: '' });
const CARVINGS = [
  wooden(0, 'painted Mickey Mouse redwood sculpture on a gallery pedestal'),
  wooden(0, 'natural-finish Minnie Mouse redwood sculpture on a display table'),
  wooden(0, 'painted Winnie the Pooh redwood sculpture in a glass case'),
  wooden(1, 'natural-finish Grogu redwood sculpture on a gallery shelf'),
  wooden(1, 'painted Darth Vader redwood bust in a glass case'),
  wooden(1, 'unpainted Pinocchio redwood carving beside a gallery wall'),
];

test('two pictures of one scene are a repeat, and every good pair from both real runs is not', () => {
  const picture = (row) => ({ subject: row.subject, shows: row.shows });
  for (const [first, second] of [['story-2-0', 'story-2-1'], ['story-4-0', 'story-4-1']]) {
    assert.equal(repeatsScene(run2(second).shows, [picture(run2(first))]), true, second);
    assert.equal(repeatLevel({ subject: run2(second).subject }, [{ ...picture(run2(first)), sameStory: true }]), 2, second);
  }
  const good = [...REVIEWS2.map((row) => ({ run: 2, id: row.card, ...row })), ...liveRun.cards.map((row) => ({ run: 1, ...row }))]
    .filter((row) => row.verdict === 'matches');
  assert.ok(good.length >= 17);
  for (const a of good) {
    for (const b of good) {
      if (a === b || a.run !== b.run || a.id.slice(0, 7) !== b.id.slice(0, 7)) continue;
      assert.equal(repeatsScene(a.shows, [picture(b)]), false, `${a.run} ${a.id} against ${b.id}`);
    }
  }
});

test('a repeated scene is rejected even when the reviewer lets it through, and the card moves on', async () => {
  const said = { 1: run2('story-4-0').shows, 2: run2('story-4-1').shows };
  const s = await studio({
    episode: { stories: [DEC29.stories[3]], sources: DEC29.sources },
    review: (n) => accept(said[n] || 'A line of guests outside the theater.'),
  });
  const { items } = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  assert.deepEqual(items.map((item) => item.status), ['ready', 'ready']);
  assert.deepEqual(items[1].generation_attempts[0].failed_checks, ['not_duplicate']);
  assert.notEqual(items[1].generation_attempts[1].subject, items[1].generation_attempts[0].subject);
});

test('each card gets its own moment, and new subjects are asked for when both parts would show one scene', async () => {
  const asked = [];
  const more = (payload) => (/Simu Liu/.test(payload.sources[0].title)
    ? [{ passage: 0, moment: 'the guest greeting after his final performance', subject: 'guests in a greeting line outside the America Gardens Theatre', location: 'EPCOT', lighting: 'evening', prompt: 'A greeting line.', place: '', facts: '' }]
    : [{ passage: 0, moment: 'the Disney app is now this enormous bundle', subject: 'resort hotel lobby seating with a covered tray meal, mobile order', location: 'Disney World Resort', lighting: 'indoor', prompt: 'A tray.', place: '', facts: '' }]);
  const s = await studio({ episode: { stories: [DEC29.stories[1], DEC29.stories[3]], sources: DEC29.sources }, aiText: secondWriter({ asked, more }) });
  const { items } = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  assert.equal(s.prompts.length, 4, 'nothing is drawn only to be thrown away');
  // The episode has no other phone, so one in use beside the food may show the ordering.
  assert.match(items[1].visual_shot.subject, /using a smartphone beside a meal tray/);
  assert.match(items[3].visual_shot.subject, /greeting line/);
  // The writer said part 0. The words it quoted are spoken in part 1.
  assert.equal(items[3].visual_shot.passage, 1);
  assert.match(items[3].visual_shot.moment, /guest greeting/);
  assert.ok(s.reviews.some((call) => /The words this picture is for: "the guest greeting/.test(call.reviewQuestion)));
  assert.ok(asked.some((payload) => payload.needs_shots_for_passages?.includes(1) && payload.already_written.length));
});

test('rides, stores, brands and films are never treated as people to avoid', async () => {
  const evidence = `${DEC29.stories[5]} ${DEC29.sources.map((source) => source.article_text || '').join(' ')}`;
  for (const name of ['TRON', 'Cosmic Rewind', 'Haunted Mansion', 'Guardians of the Galaxy', 'Buzz', 'The Florida Buzz', 'Superdry', 'Castaway Cay']) assert.equal(isPlaceOrBrand(name, evidence), true, name);
  for (const name of ['Simu Liu', 'Joe Rohde', 'Walt Disney', 'Ron Daniels', 'Harry Potter']) assert.equal(isPlaceOrBrand(name, evidence, ['Simu Liu', 'Joe Rohde', 'Ron Daniels']), false, name);
  const briefs = {};
  for (const still of planOf(DEC29)) {
    briefs[cardOf(still)] = await writeStoryBrief({ aiText: secondWriter(), story: still.story, sources: still.storySources, storyKey: 'k', passages: still.briefPassages });
  }
  const rides = briefs['story-1-0'].shots.map((shot) => shot.subject).join('; ');
  assert.match(rides, /TRON/);
  assert.match(rides, /Cosmic Rewind/);
  assert.match(briefs['story-6-1'].topic, /Superdry/);
  assert.equal(briefs['story-6-1'].avoid.includes('Superdry'), false);
  assert.deepEqual(briefs['story-4-0'].avoid.includes('Simu Liu'), true);
});

test('tiny marks never reject a picture, and readable brands still do', async () => {
  for (const issue of run2('story-5-1', false).issues) assert.equal(isIncidentalMark(issue), true, issue);
  for (const issue of [...run2('story-1-1', false).issues, 'A large logo covers the ship hull.', 'The sign text is clearly readable.']) assert.equal(isIncidentalMark(issue), false, issue);
  const answers = [run2('story-5-1', false), run2('story-1-1', false)];
  const s = await studio({ review: (n) => (answers[n - 1] ? { ...answers[n - 1], checks: passing, relevanceAcceptable: false } : accept(`other thing ${n}`)) });
  const { items } = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  assert.deepEqual(items.map((item) => item.generation_attempts.length), [1, 2]);
});

test('a story about characters names them plainly, and only the ones it mentions', async () => {
  const still = planOf(redwood)[0];
  const shots = [...CARVINGS.slice(0, 1), wooden(0, 'painted Goofy redwood sculpture on a pedestal'), wooden(0, 'painted redwood characters on a table'), ...CARVINGS.slice(3, 4)];
  const aiText = { generateText: async () => JSON.stringify({ headline: 'Redwood Carvings Arrive', description: '', topic: 'redwood carvings', avoid: ['Ron Daniels', 'Mickey Mouse', 'Grogu'], shots }) };
  const brief = await writeStoryBrief({ aiText, story: still.story, sources: still.storySources, storyKey: 'k', passages: still.briefPassages });
  const subjects = brief.shots.map((shot) => shot.subject).join('; ');
  assert.match(subjects, /Mickey Mouse/);
  assert.match(subjects, /Grogu/);
  assert.doesNotMatch(subjects, /Goofy|\bcharacters\b/);
  assert.deepEqual(brief.avoid, ['Ron Daniels']);
  assert.match(shotPrompt(brief.shots[0]), /only characters shown are Mickey/);
  // Article details about another character stay out.
  const article = articles[Object.keys(articles).find((title) => /Redwood/.test(title))].text;
  assert.equal(fitsShownCharacters('with darker stain around the visor', article, ['mickey']), false);
  assert.equal(fitsShownCharacters('An unpainted standing Pinocchio carving', article, ['pinocchio']), true);
  assert.equal(fitsShownCharacters('created the pieces from salvaged ancient redwood', article, []), true);

  // A story with no character gets none, even when the writer offers one. A news site's name is not a character.
  const cruise = planOf(DEC29).find((entry) => cardOf(entry) === 'story-2-0');
  assert.deepEqual(charactersIn(`${cruise.story} ${cruise.storySources[0].article}`), []);
  const added = await writeStoryBrief({
    aiText: { generateText: async () => JSON.stringify({ headline: 'Resort Mobile Orders Change', description: '', topic: 'mobile order pickup', avoid: [], shots: [{ ...wooden(0, 'Mickey Mouse at a mobile order pickup counter') }, { ...wooden(0, 'mobile order pickup counter with food bags') }] }) },
    story: cruise.story, sources: cruise.storySources, storyKey: 'k', passages: cruise.briefPassages,
  });
  assert.ok(added.shots.every((shot) => !/Mickey/.test(shotPrompt(shot))));
  // Real people keep their rule.
  assert.ok(added.shots.length && mentionsAvoided('a portrait of Walt Disney', [], ['mickey']));
});

test('no picture is rejected for being, or for not being, a character of the story', async () => {
  const [stump, animals, woman] = liveRun2.reviews.filter((row) => row.card === 'story-3-0' && !row.final);
  for (const row of [stump, animals, woman]) assert.ok(row.issues.every(wantsCharacter), row.issues.join(' '));
  assert.equal(wantsCharacter('Goofy is added and the story never mentions this character.'), false);
  const answer = (row) => ({ ...row, acceptable: false, relevanceAcceptable: false, checks: { ...passing, ...row.checks } });
  const tries = async (first) => {
    const s = await studio({ episode: redwood, aiText: secondWriter({ change: (brief) => ({ ...brief, shots: CARVINGS }) }), review: (n) => (n === 1 ? first : accept(`carving ${n}`)) });
    const board = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
    assert.match(s.reviews[0].reviewQuestion, /Characters this story mentions, which may be shown and never have to be: .*Mickey/);
    return board.items[0].generation_attempts.length;
  };
  assert.equal(await tries(answer(animals)), 1);
  assert.equal(await tries(answer(stump)), 2, 'a stump is turned down for its shape');
  const listed = { ...refuse('no_added_character', 'A painted Mickey Mouse sculpture on a pedestal.'), issues: ['The sculpture is a recognizable Mickey Mouse.'] };
  assert.equal(await tries(listed), 1, 'a character from the story is never extra');
  const generic = { ...refuse('shows_subject', 'A painted redwood bear sculpture on a gallery pedestal.'), issues: ['It shows a generic bear rather than Mickey Mouse.'] };
  assert.equal(await tries(generic), 1);
  const missing = { ...refuse('shows_subject', 'An empty shop with bare walls.'), issues: ['It shows an empty shop rather than Mickey Mouse.'] };
  assert.equal(await tries(missing), 2, 'the product itself must be there');
  const extra = { ...refuse('no_added_character', 'A painted Goofy sculpture on a pedestal.'), issues: ['Goofy is not mentioned by this story.'] };
  assert.equal(await tries(extra), 2);
});

/** Refuses every request that names a character, even inside the name of a place. */
const refusingCharacters = (s) => async () => {
  if (charactersIn(s().prompts.at(-1), { venues: true }).length) throw blockedError();
  return photo();
};

test('when every character request is refused, character stories still finish with every card ready', async () => {
  const breakfast = {
    stories: ['Minnie’s Holiday Dine breakfast is back at Hollywood and Vine in Hollywood Studios. Minnie, Mickey and Goofy greet guests at the tables. The buffet includes Mickey waffles and holiday decorations, and the price stays below other meals. '
      + 'Chef Mickey’s at the Contemporary Resort is the other big breakfast people compare it with. Families can meet Mickey and Pluto there too, and the monorail passes right through the building overhead.'],
    sources: [{ source_kind: 'article', title: 'Minnie’s Holiday Dine Breakfast Returns', summary: 'Minnie Mouse hosts a holiday breakfast buffet at Hollywood and Vine.', url: 'https://thefloridabuzz.com/article/minnie-breakfast' }],
  };
  const meals = [
    'Minnie Mouse greeting guests beside a breakfast table', 'Mickey waffles on a white breakfast plate', 'Goofy waving beside the holiday buffet',
    'Chef Mickey’s breakfast buffet line', 'Pluto beside a breakfast table', 'Minnie Mouse holiday breakfast stage',
  ].map((subject, i) => ({ passage: i % 2, moment: '', subject, location: i === 3 ? 'Chef Mickey’s' : 'Hollywood and Vine', lighting: 'indoor', prompt: `A photograph of ${subject}.`, place: '', facts: '' }));
  const everywhere = { stories: [redwood.stories[0], breakfast.stories[0]], sources: [...redwood.sources, ...breakfast.sources] };
  const inOtherWords = [
    wooden(0, 'painted redwood sculpture on a gallery pedestal'), wooden(0, 'redwood figure with round black ears and white gloves'),
    wooden(0, 'natural-finish redwood helmet with a dark visor'), wooden(0, 'painted Stormtrooper redwood bust'),
  ];
  const writers = {
    'only offers characters': (payload) => (/Redwood/.test(payload.sources[0].title) ? CARVINGS : meals),
    'rewords the refused subject': () => inOtherWords,
    'has nothing more to offer': () => [],
  };
  for (const [name, more] of Object.entries(writers)) {
    for (const picky of [false, true]) {
      const seen = new Map();
      let s;
      s = await studio({
        episode: everywhere,
        aiText: { generateText: async (_system, user) => {
          const payload = JSON.parse(user);
          const shots = payload.tried ? more(payload) : /Redwood/.test(payload.sources[0].title) ? CARVINGS : meals;
          return JSON.stringify({ headline: payload.sources[0].title, description: '', topic: /Redwood/.test(payload.sources[0].title) ? 'redwood carvings' : 'Minnie’s holiday breakfast', avoid: [], shots });
        } },
        generate: (...args) => refusingCharacters(() => s)(...args),
        // A picky reviewer also turns down the first picture it sees for each card.
        review: (_n, input) => {
          seen.set(input.slug, (seen.get(input.slug) || 0) + 1);
          return picky && seen.get(input.slug) === 1 ? refuse('matches_story') : accept(`picture ${s.reviews.length}`);
        },
      });
      const { items, failedCount } = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
      const label = `${name}${picky ? ', picky reviewer' : ''}`;
      assert.equal(failedCount, 0, label);
      assert.equal(items.length, 4, label);
      for (const item of items) {
        assert.equal(item.status, 'ready', `${label}: ${item.id}`);
        assert.ok(item.public_url && item.generation_attempts.length <= 5, label);
        const subjects = item.generation_attempts.map((attempt) => attempt.subject);
        assert.equal(new Set(subjects).size, subjects.length, `${label}: ${subjects.join('; ')}`);
        const firstRefusal = item.generation_attempts.findIndex((attempt) => attempt.outcome.includes('moderation'));
        const after = firstRefusal < 0 ? [] : item.generation_attempts.slice(firstRefusal + 1).map((attempt) => attempt.subject);
        for (const subject of after) assert.ok(charactersIn(subject).length || !hintsAtCharacter(subject), `${label}: ${subject}`);
        assert.ok(!after.includes('painted redwood sculpture on a gallery pedestal'), 'a refused subject is not sent again without its name');
        assert.deepEqual(charactersIn(item.prompt, { venues: true }), [], `${label}: ${item.id}`);
      }
      for (const story of ['story-1', 'story-2']) {
        const refusals = items.filter((item) => item.segment_slug === story).flatMap((item) => item.generation_attempts).filter((attempt) => attempt.outcome.includes('moderation'));
        const names = refusals.flatMap((attempt) => attempt.characters);
        assert.equal(new Set(names).size, names.length, `${label}: a refused character is not asked for again`);
      }
    }
  }
});

test('a story never runs out of plain places to show, and each one is free of characters', () => {
  for (const still of [...planOf(DEC29), ...planOf(stories.dec25)]) {
    const shots = settingShots({ brief: {}, story: still.story, sources: still.storySources });
    assert.ok(shots.length >= 2, cardOf(still));
    for (const shot of shots) {
      assert.deepEqual(charactersIn(shotPrompt(shot), { venues: true }), []);
      assert.equal(mentionsAvoided(shot.subject), false, shot.subject);
    }
  }
});

test('ten cards redone on an older board avoid what the two kept pictures really show', async () => {
  const asked = [];
  const canopy = 'A glowing blue TRON canopy over a coaster track at night.';
  const shop = 'A dark closed clothing store entrance with shut glass doors.';
  let s;
  s = await studio({
    episode: DEC29,
    aiText: secondWriter({ asked, more: () => [] }),
    review: (_n, input) => {
      const kept = s.kept?.find(([buffer]) => buffer.equals(s.reviews.at(-1).buffer));
      return accept(kept ? kept[1] : /already used in the video/.test(input.reviewQuestion) ? 'unknown' : input.subject);
    },
  });
  // Older cards: no brief, no description, and one names a subject its picture does not have.
  const old = await olderBoard(s, Array.from({ length: 12 }, (_, i) => (i === 0 || i === 11 ? 'approved' : 'ready')));
  const items = old.map(({ visual_brief: _b, visual_shot: _s, review_shows: _r, review_version: _v, generation_attempts: _a, ...item }) => ({ ...item, subject: 'snacks' }));
  await s.save({ status: 'ready_for_review', items });
  s.kept = [[s.files.get(items[0].public_url), canopy], [s.files.get(items[11].public_url), shop]];
  asked.length = 0;
  const result = await s.board.rejectStillsBulk(await s.read(), items.slice(1, 11).map((item) => item.id), '');
  assert.ok(result);
  const after = await s.items();
  assert.deepEqual(after.map((item) => item.status), items.map((_, i) => (i === 0 || i === 11 ? 'approved' : 'ready')));
  for (const i of [0, 11]) {
    assert.equal(after[i].public_url, items[i].public_url);
    assert.equal(after[i].subject, 'snacks', 'an approved card is not changed');
  }
  assert.doesNotMatch(after[1].visual_shot.subject, /TRON/);
  assert.doesNotMatch(after[10].visual_shot.subject, /store|shop entrance|storefront/i);
  assert.ok(asked[0].same_story_pictures.some((text) => /TRON canopy/.test(text)), 'the writer is told what the kept picture shows');
  assert.ok(asked.every((payload) => [...(payload.same_story_pictures || []), ...(payload.other_pictures || [])].some((text) => /clothing store entrance/.test(text))));
  assert.equal(s.reviews.filter((call) => /already used in the video/.test(call.reviewQuestion)).length, 2, 'each kept picture is described once');
  assert.ok(after.every((item, i) => i === 0 || i === 11 || item.generation_attempts.length <= 5));
});

/** Refuses any request naming one of these characters. */
const refusingOnly = (s, names) => async () => {
  if (charactersIn(s().prompts.at(-1), { venues: true }).some((name) => names.includes(name))) throw blockedError();
  return photo();
};
const carvingWriter = () => secondWriter({ change: (brief) => ({ ...brief, shots: CARVINGS }) });

test('a card asks for one character at most, then shows finished animal carvings', async () => {
  const askedFor = (item) => item.generation_attempts.filter((attempt) => charactersIn(attempt.subject).length);
  const writer = { generateText: async (_system, user) => {
    const payload = JSON.parse(user);
    return JSON.stringify(payload.tried ? liveRun4.writer['story-3-0'] : liveRun4.writer.brief);
  } };
  // Every character is blocked, as in the fourth real run, or every character picture fails the check.
  for (const blocks of [true, false]) {
    let s;
    s = await studio({
      episode: redwood,
      aiText: writer,
      generate: blocks ? (...args) => refusingCharacters(() => s)(...args) : photo,
      review: (_n, input) => (charactersIn(input.subject).length ? refuse('finished_object', 'The figure is a rough block.') : accept(input.subject)),
    });
    const { items } = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
    for (const item of items) {
      assert.equal(item.status, 'ready', item.id);
      assert.equal(askedFor(item).length, 1, `${item.id} asks for one character`);
      assert.equal(item.generation_attempts.length, 2);
      assert.match(item.visual_shot.subject, /^(?:one )?finished hand-carved redwood .*(?:owl|bear)/);
    }
    assert.notEqual(items[0].visual_shot.subject, items[1].visual_shot.subject);
    assert.notDeepEqual(askedFor(items[0])[0].subject, askedFor(items[1])[0].subject, 'a refused character is not asked for again');
  }
});

test('the carving pictures of the fourth real run get the right answer', async () => {
  for (const row of liveRun4.reviews) {
    let s;
    s = await studio({
      episode: redwood,
      aiText: secondWriter({ change: (brief) => ({ ...brief, shots: [wooden(0, row.shot)] }) }),
      review: (_n, input) => (input.subject.startsWith(row.shot)
        ? { ...accept(row.shows), checks: row.checks, issues: row.issues, acceptable: row.good, relevanceAcceptable: row.good, correction: row.correction }
        : accept(input.subject)),
    });
    const { items: [card] } = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
    const [first] = card.generation_attempts;
    assert.ok(first.subject.startsWith(row.shot), first.subject);
    assert.equal(first.outcome === 'accepted', row.good, `call ${row.call}`);
    if (!row.good) assert.ok(first.failed_checks.includes('finished_object'), `call ${row.call} keeps the reviewer's own check`);
  }
  for (const clear of ['A finished carved wood owl sculpture perched on a stump.', 'A finished fox carving on a rough block base.', 'A Mickey Mouse sculpture on a raw log.']) assert.equal(isShapeless(clear), false, clear);
  for (const unclear of [
    'A rough block of wood on a pedestal.', 'A stump-like carving on a black base.', 'A bird-like twisted wood form.', 'A twisted carving, rather than an owl, in a case.',
    'An abstract wood sculpture that could be a bird.', 'A framed fox print hangs behind a twisted wood form.', 'A twisted wood form on a table; a carved owl sits at the left.',
  ]) assert.equal(isShapeless(unclear), true, unclear);
});

test('blocks saved by the earlier version only rule out the characters they name', async () => {
  let s;
  s = await studio({ episode: redwood, aiText: carvingWriter(), generate: (...args) => refusingOnly(() => s, ['mickey', 'minnie'])(...args) });
  const old = await olderBoard(s, ['ready', 'ready']);
  // The attempts of card 3-0 as the third real run saved them. Older boards have no list of characters.
  for (const characters of [true, false]) {
    const saved = [['mickey', 'painted Mickey Mouse redwood sculpture on a gallery pedestal'], ['minnie', 'natural-finish Minnie Mouse redwood sculpture on a gallery pedestal']]
      .map(([name, subject], i) => ({ attempt: i + 1, outcome: 'output_moderation', subject, ...(characters ? { characters: [name] } : {}) }));
    await s.save({ status: 'ready_for_review', items: old.map((item, i) => (i ? item : { ...item, generation_attempts: saved })) });
    s.prompts.length = 0;
    await s.board.rejectStillsBulk(await s.read(), old.map((item) => item.id), '');
    const after = await s.items();
    assert.ok(after.every((item) => item.status === 'ready'));
    assert.ok(s.prompts.every((prompt) => !/Mickey|Minnie/.test(prompt)), 'a refused character is not asked for again');
    assert.ok(after.some((item) => charactersIn(item.visual_shot.subject).length), 'the others are still used');
  }
});

test('a typed direction is always tried once, first and unchanged, even after a saved block', async () => {
  const saved = ['Mickey Mouse', 'Minnie Mouse'].map((name, i) => ({ attempt: i + 1, outcome: 'output_moderation', subject: `painted ${name} redwood sculpture on a gallery pedestal`, characters: [charactersIn(name)[0]] }));
  const redo = async ({ note, refuses = [], review }) => {
    let s;
    s = await studio({ episode: redwood, aiText: carvingWriter(), review, generate: (...args) => refusingOnly(() => s, refuses)(...args) });
    const old = await olderBoard(s, ['ready', 'ready']);
    await s.save({ status: 'ready_for_review', items: old.map((item, i) => (i ? item : { ...item, generation_attempts: saved })) });
    await s.board.rejectStill(await s.read(), old[0].id, note);
    const [card, other] = await s.items();
    assert.equal(other.public_url, old[1].public_url);
    return { card, s };
  };

  // The direction that was silently replaced on the board of the third run.
  const helmet = await redo({ note: 'Mandalorian helmet carving' });
  assert.match(helmet.card.visual_shot.subject, /Mandalorian helmet carving/i);
  assert.equal(helmet.s.prompts.length, 1);
  assert.equal(helmet.card.review_note, '');

  // A character refused earlier gets one more try when Gene asks for it by name, and it can work.
  const works = await redo({ note: 'painted Mickey Mouse redwood sculpture on a gallery pedestal' });
  assert.match(works.card.visual_shot.subject, /Mickey/);
  assert.equal(works.card.review_note, '');

  const blocked = await redo({ note: 'painted Mickey Mouse redwood sculpture on a gallery pedestal', refuses: ['mickey'] });
  assert.equal(blocked.card.status, 'ready');
  assert.match(blocked.s.prompts[0], /Mickey/);
  assert.equal(blocked.s.prompts.filter((prompt) => /Mickey/.test(prompt)).length, 1, 'tried once, never reworded');
  assert.equal(blocked.s.prompts.filter((prompt) => charactersIn(prompt).length).length, 1, 'the typed character is the one character try');
  assert.ok(blocked.card.generation_attempts.slice(saved.length + 1).every((attempt) => !hintsAtCharacter(attempt.subject) || charactersIn(attempt.subject).length));
  assert.match(blocked.card.review_note, /^OpenAI blocked your direction “painted Mickey Mouse.*”\. It was tried once and not reworded\. This picture shows something else/);

  // A picture that was made but failed the check says so too.
  const failed = await redo({
    note: 'glass case of redwood owls',
    review: (_n, input) => (/owls/.test(input.subject) ? refuse('shows_subject', 'An empty glass case.') : accept(input.subject)),
  });
  assert.equal(failed.card.status, 'ready');
  assert.doesNotMatch(failed.card.visual_shot.subject, /owls/);
  assert.match(failed.card.review_note, /did not pass the check.*This picture shows something else/);
});

test('a short or general direction is used, and leaving out a real person is said on the card', async () => {
  const ship = { passage: 0, moment: '', subject: 'cruise ship scale model in a glass case', location: 'EPCOT', lighting: 'indoor', prompt: 'One whole cruise ship model.', place: '', facts: '' };
  // The writer leaves the person out, with and without saying so.
  for (const avoid of [['Tom Hanks'], []]) {
    const s = await studio({ aiText: { generateText: async (_system, user) => {
      const typed = JSON.parse(user).direction || '';
      const shots = /Christmas/.test(typed) ? [] : [ship];
      return JSON.stringify({ headline: 'Cruise Display Opens', description: '', topic: 'cruise ship display', avoid: /Hanks/.test(typed) ? avoid : [], shots });
    } } });
    const [card] = await olderBoard(s, ['ready', 'ready']);
    await s.board.rejectStill(await s.read(), card.id, 'Magic Kingdom at Christmas');
    assert.match(s.prompts[0], /Magic Kingdom at Christmas/i);
    assert.equal((await s.items())[0].review_note, '');
    await s.board.rejectStill(await s.read(), card.id, 'Tom Hanks waving to fans');
    assert.ok(s.prompts.every((prompt) => !/Hanks/.test(prompt)));
    assert.match((await s.items())[0].review_note, /^Real people are never shown/);
  }
});

const run3 = (card, final = true) => liveRun3.reviews.find((row) => row.card === card && row.final === final);

test('a "not a character" refusal is overturned whatever else it says, and a shapeless piece still fails', async () => {
  const five = run3('story-3-0', false);
  assert.ok(five.issues.some((issue) => /abstract/i.test(issue)));
  assert.ok(five.issues.every(wantsCharacter), five.issues.join(' '));
  const verdict = async (row, change = {}) => {
    const s = await studio({
      episode: redwood, aiText: carvingWriter(),
      review: (n) => (n === 1 ? { ...row, relevanceAcceptable: row.acceptable, checks: { ...passing, ...row.checks }, ...change } : accept(`carving ${n}`)),
    });
    return (await s.pipeline.prepareStillsBoard(await s.read(), { force: true })).items[0].generation_attempts[0];
  };
  const complaint = { ...five, acceptable: false };
  const animals = await verdict(complaint, { shows: 'Five finished redwood animal carvings, a bear, an owl, a fox, a heron and a turtle, on white pedestals.' });
  assert.equal(animals.outcome, 'accepted', 'the same complaint about finished animals is overturned');
  // The two pictures the live reviewer passed.
  for (const id of ['story-3-0', 'story-3-1']) {
    const attempt = await verdict({ ...run3(id), acceptable: true });
    assert.deepEqual(attempt.failed_checks, ['finished_object'], id);
  }
  assert.equal(isShapeless('A twisted, abstract wood form on a pedestal.', 'an abstract sculpture show'), false, 'an abstract work may look abstract');
  assert.equal(isShapeless('A carved owl with a smooth finish, not a rough block.'), false);
  assert.equal(isShapeless('A carved wooden bear with rough bark at its base.'), false);
});

test('a building\'s look is never guessed, and a little-known ride building is not accepted from its picture', async () => {
  const article = 'Cosmic Rewind is open late. The new theater is a round white building beside the lake.';
  assert.equal(withoutInventedLook('Cosmic Rewind circular ride building and illuminated forecourt', article), 'Cosmic Rewind ride building and illuminated forecourt');
  assert.equal(withoutInventedLook('a round white building beside the lake', article), 'a round white building beside the lake', 'the article says so');
  assert.equal(withoutInventedLook('a futuristic pavilion at night', article), 'a pavilion at night');
  for (const kept of ['Spaceship Earth, a geodesic sphere, at night', 'TRON canopy, a curved glowing structure', 'curved glass case of ship models', 'white ocean cruise ship models', 'carved wooden castle tower sculpture', 'round exhibit table']) {
    assert.equal(withoutInventedLook(kept, ''), kept);
  }
  assert.equal(knownLook('The attraction is a large silver domed pavilion', article), '');
  assert.equal(knownLook('Glass cases and framed art line the gallery', article), 'Glass cases and framed art line the gallery');
  for (const subject of ['Guardians of the Galaxy: Cosmic Rewind ride building at night', 'Cosmic Rewind at night', 'ride pavilion entrance']) assert.equal(isUnknownBuilding(subject), true, subject);
  for (const subject of ['Spaceship Earth at night', 'TRON canopy at night', 'closed clothing store entrance', 'quick-service counter under a canopy', 'cruise ship models in a glass case', 'castle tower sculpture on a pedestal']) assert.equal(isUnknownBuilding(subject), false, subject);

  const still = planOf(DEC29).find((entry) => cardOf(entry) === 'story-1-1');
  const brief = await writeStoryBrief({
    aiText: { generateText: async () => JSON.stringify(liveRun3.briefs['story-1']) }, story: still.story, sources: still.storySources, storyKey: 'k', passages: still.briefPassages,
  });
  assert.doesNotMatch(brief.shots.map((shot) => shotPrompt(shot)).join(' '), /\bcircular\b/i);
  const building = run3('story-1-1');
  assert.equal(showsUnknownBuilding(building.shows), true);
  const s = await studio({
    episode: { stories: [DEC29.stories[0]], sources: DEC29.sources },
    review: (n) => (n === 1 ? accept(building.shows) : accept(`snacks ${n}`)),
  });
  const { items } = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  assert.deepEqual(items[0].generation_attempts[0].failed_checks, ['no_invented_original']);
  assert.ok(items.every((item) => item.status === 'ready'));
});

test('a story about ordering always shows the order, in the request and in the picture', async () => {
  for (const about of ['resort mobile ordering', 'Order ahead at Disney hotels', 'online ordering']) assert.equal(isAboutOrdering(about), true, about);
  for (const about of ['cruise ship display', 'After Hours in order of price', 'holiday breakfast']) assert.equal(isAboutOrdering(about), false, about);
  const counter = run3('story-2-1');
  assert.equal(showsOrder(counter.shows), false);
  assert.equal(showsOrder('A counter with no bags or phones.'), false);
  const still = planOf(DEC29).find((entry) => cardOf(entry) === 'story-2-1');
  const brief = await writeStoryBrief({
    aiText: { generateText: async () => JSON.stringify(liveRun3.briefs['story-2']) }, story: still.story, sources: still.storySources, storyKey: 'k', passages: still.briefPassages,
  });
  assert.ok(brief.shots.length >= 2);
  for (const shot of brief.shots) assert.equal(showsOrder(shot.subject), true, shot.subject);
  const s = await studio({
    episode: { stories: [DEC29.stories[1]], sources: DEC29.sources },
    review: (n, input) => (n === 1 ? accept(counter.shows) : accept(input.subject)),
  });
  const { items } = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
  assert.deepEqual(items[0].generation_attempts[0].failed_checks, ['shows_service']);
  assert.match(s.prompts[1], /paper food bags/);
  assert.ok(items.every((item) => item.status === 'ready'));
  assert.ok(items.filter((item) => /phone/i.test(item.visual_shot.subject)).length <= 1);
});

test('every weak final picture of the three real runs fails the new rules, and the good ones pass', () => {
  const finals = replay.reviews.filter((row) => row.used);
  const wrong = finals.filter((row) => (row.person === 'weak') !== (row.failed.length > 0)).map((row) => row.picture);
  // Abstract pieces a person called a borderline match. The same flaw made two later pictures weak.
  assert.deepEqual(wrong, ['T1 3-1 try 3']);
  assert.equal(finals.filter((row) => row.person === 'weak').length, 10);
  // What the code decides by itself never fails a good picture.
  for (const row of finals.filter((entry) => entry.person === 'good' && !wrong.includes(entry.picture))) {
    assert.equal(isShapeless(row.shows), false, row.picture);
    assert.equal(showsUnknownBuilding(row.shows), false, row.picture);
    if (isAboutOrdering(row.story)) assert.equal(showsOrder(row.shows), true, row.picture);
  }
  for (const rule of [/finished_object: /, /shows_service: /, /no_invented_original: /, /a carved bird or fox passes/]) assert.match(STILL_REVIEW_INSTRUCTIONS, rule);
});

test('a carving is asked for with a clear shape, and cards finish even when every plain carving comes out shapeless', async () => {
  assert.equal(withClearShape('salvaged redwood sculpture collection on pedestals'), 'salvaged redwood animal sculpture collection on pedestals');
  assert.equal(withClearShape('painted redwood figure sculptures'), 'painted redwood animal sculptures');
  for (const kept of ['painted Mickey Mouse redwood sculpture', 'redwood helmet-style sculpture', 'carved owl sculpture', 'cruise ship models']) assert.equal(withClearShape(kept), kept);
  assert.equal(withClearShape('steel sculpture', 'an abstract sculpture show'), 'steel sculpture');
  for (const more of [() => [], () => [wooden(0, 'natural redwood carving on a table'), wooden(0, 'redwood figurines on a shelf')]]) {
    let s;
    s = await studio({
      episode: redwood,
      aiText: secondWriter({ more, change: (brief) => ({ ...brief, shots: CARVINGS }) }),
      generate: (...args) => refusingCharacters(() => s)(...args),
      review: (_n, input) => accept(/sculpture|carving|figurine/i.test(input.subject) ? 'A twisted, abstract wood form on a pedestal.' : input.subject),
    });
    const { items } = await s.pipeline.prepareStillsBoard(await s.read(), { force: true });
    for (const item of items) {
      assert.equal(item.status, 'ready', item.id);
      assert.ok(item.generation_attempts.length <= 5);
    }
  }
});
