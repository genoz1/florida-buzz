'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Jimp } = require('jimp');
const { createVideoPipeline, planTopicVisuals } = require('../lib/podcasts/videoPipeline');
const { createMemoryStore } = require('../lib/podcasts/memoryStore');
const { getStillsBoard, reconcileEpisodeStillsBoard, reconcileIdleStillsBoard } = require('../lib/podcasts/youtubeStillsReview');
const { buildScenePlan } = require('../lib/podcasts/videoPlan');
const {
  excludedSources,
  planStillsFromScript,
  reconcileStillsBoardItems,
} = require('../lib/podcasts/stillsScriptPlan');

const SCRIPT = `=== SEGMENT: open ===
Geno: Welcome to the Florida Buzz Disney podcast. I'm your host Geno, and thank you for joining us. Here's what's happening at Disney World. Let's go.
Geno: Today the Mexico pyramid looks fresher and Festival of the Lion King has a theater permit.
=== SEGMENT: story-1 ===
Geno: The scaffolding is down at the Mexico Pavilion pyramid at EPCOT, and the blue details look brighter.
=== SEGMENT: story-2 ===
Geno: Disney filed a construction permit for Festival of the Lion King at Animal Kingdom. The show is still open.
Geno: Nearby, Tropical Americas and a new carousel project are taking shape, plus electrical work near the former Boneyard.
=== SEGMENT: midroll ===
Geno: Undercover Tourist is a Florida Buzz partner for Disney tickets and hotels.
=== SEGMENT: story-3 ===
Geno: Holiday popcorn buckets, sippers, and straw clips are now sold to daytime guests.
=== SEGMENT: close ===
Geno: Thanks for listening. Like and subscribe if you are watching on YouTube.`;

const SOURCES = [
  {
    title: 'Scaffolding Comes Down at EPCOT’s Mexico Pavilion Pyramid',
    url: 'https://thefloridabuzz.com/article/epcot-mexico-pavilion-pyramid-refurbishment-update',
    source_kind: 'article',
    included: true,
  },
  {
    title: 'Disney Files Construction Permit for Lion King Theater',
    url: 'https://thefloridabuzz.com/article/festival-of-the-lion-king-theater-construction-permit',
    source_kind: 'article',
    included: true,
  },
  {
    title: 'Holiday Disney Souvenirs Expand to Daytime Sales at Disney World',
    url: 'https://thefloridabuzz.com/article/disney-world-holiday-popcorn-buckets-and-sippers',
    source_kind: 'article',
    included: true,
    summary: 'Several holiday popcorn buckets, sippers and straw clips are now sold to daytime guests.',
  },
  {
    title: 'A Grown-Up’s Guide to Meeting Disney Characters',
    url: 'https://thefloridabuzz.com/article/disney-character-meet-and-greet-tips-for-adults',
    source_kind: 'article',
    included: true,
  },
  {
    title: 'Permit Filed for Electrical Work Near Animal Kingdom’s New Carousel',
    url: 'https://thefloridabuzz.com/article/animal-kingdom-carousel-electrical-work-permit',
    source_kind: 'article',
    included: true,
  },
];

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

function wrapStore(store) {
  const files = new Map();
  store.uploadBytes = async (_bucket, storagePath, bytes) => {
    files.set(storagePath, Buffer.from(bytes));
    return `https://example.test/${storagePath}`;
  };
  store._files = files;
  return store;
}

test('an article excluded from the final script cannot produce a YouTube still', async () => {
  const planned = planStillsFromScript({ scriptText: SCRIPT, sources: SOURCES });
  const labels = planned.stills.map((still) => `${still.label} ${still.sourceTitle} ${still.passage}`).join('\n');
  assert.equal(planned.stills.some((still) => /character|meet|grown-up/i.test(`${still.label} ${still.sourceTitle}`)), false);
  assert.doesNotMatch(labels, /Grown-Up|Meeting Disney Characters|Adult Character/i);
  assert.ok(excludedSources(SCRIPT, SOURCES).some((source) => /Meeting Disney Characters/.test(source.title)));

  const generatedLabels = [];
  const store = wrapStore(createMemoryStore());
  const show = await store.getShow('florida-buzz-disney');
  const episode = await store.createEpisode(show.id, {
    title: 'Script driven',
    slug: 'script-driven',
  });
  for (const source of SOURCES) await store.addSource(episode.id, source);
  await store.updateEpisode(episode.id, {
    status: 'published',
    script_text: SCRIPT,
    audio_url: 'https://example.test/episode.mp3',
  });

  const generated = await photoBuffer(9);
  const pipeline = createVideoPipeline({
    cfg: { artworkBucket: 'podcast-artwork', youtubeImagesPerTopic: 2, youtubeIntroSeconds: 8.3 },
    store,
    supabase: null,
    deps: {
      resolveScenePlan: async (ep) => {
        const sources = await store.listSources(ep.id);
        const stillPlan = planStillsFromScript({
          scriptText: ep.script_text,
          sources,
          imagesPerTopic: 2,
        });
        return {
          plan: buildScenePlan({
            scriptText: ep.script_text,
            totalSeconds: 720,
            bumperSeconds: 8.3,
            stillPlan,
            sources,
            episodeId: ep.id,
          }),
        };
      },
      findPlaceReferencePhoto: async () => null,
      validateGeneratedImage: async () => ({ acceptable: true, issues: [], correction: '' }),
      generateValidatedImageResult: async (prompt, context, opts) => {
        generatedLabels.push(`${context?.title || ''} ${prompt}`);
        const buffer = await opts.generate(prompt);
        await opts.store(buffer);
        return { status: 'accepted' };
      },
      generateImage: async () => generated,
    },
  });

  const fresh = await store.getEpisodeById(episode.id);
  const board = await pipeline.prepareStillsBoard(fresh, { force: true });
  assert.equal(board.items.some((item) => /character|meet|grown-up/i.test(`${item.label} ${item.subject || ''}`)), false);
  assert.equal(generatedLabels.some((text) => /Meeting Disney Characters|Adult Character|Grown-Up/i.test(text)), false);
  assert.ok(board.items.every((item) => item.passage || item.caption));
  assert.ok(board.items.every((item) => item.segment_slug && item.segment_slug.startsWith('story-')));
});

test('planner titles follow narration order instead of article list order', () => {
  const planned = planStillsFromScript({ scriptText: SCRIPT, sources: SOURCES });
  const story3 = planned.stills.filter((still) => still.segmentSlug === 'story-3');
  assert.ok(story3.length);
  assert.match(`${story3[0].label} ${story3[0].sourceTitle} ${story3[0].passage}`, /Holiday Disney Souvenirs|popcorn|sippers/i);
  assert.doesNotMatch(story3[0].label, /Lion King|Character/i);
  const story2Subjects = [...new Set(planned.stills.filter((still) => still.segmentSlug === 'story-2').map((still) => still.sourceTitle))];
  assert.ok(story2Subjects.some((title) => /Lion King/.test(title)));
  assert.ok(story2Subjects.some((title) => /Carousel/.test(title)));
});

test('multi-subject segments get separate stills timed to each passage', () => {
  const planned = planStillsFromScript({ scriptText: SCRIPT, sources: SOURCES });
  const plan = buildScenePlan({
    scriptText: SCRIPT,
    totalSeconds: 720,
    bumperSeconds: 8.3,
    stillPlan: planned,
    sources: SOURCES,
  });
  const story2 = plan.scenes.filter((scene) => scene.segmentSlug === 'story-2');
  assert.ok(story2.length >= 2);
  assert.notEqual(story2[0].subject, story2[1].subject);
  assert.match(story2[0].passage, /Lion King/i);
  assert.match(story2[story2.length - 1].passage, /carousel|Boneyard|Tropical Americas/i);
  const kinds = plan.scenes.map((scene) => scene.kind);
  assert.equal(kinds[0], 'cover');
  assert.ok(kinds.includes('agenda'));
  assert.ok(kinds.includes('partner'));
  assert.equal(plan.scenes[plan.scenes.length - 1].kind, 'brand');
  const topicOrder = plan.scenes.filter((scene) => scene.kind === 'topic').map((scene) => scene.segmentSlug);
  assert.deepEqual([...new Set(topicOrder)], ['story-1', 'story-2', 'story-3']);
});

test('script changes drop obsolete stills and keep approved images that still match', () => {
  const planned = planStillsFromScript({ scriptText: SCRIPT, sources: SOURCES });
  const existing = [
    {
      id: 'story-1-0',
      segment_slug: 'story-1',
      image_index: 0,
      label: planned.stills.find((still) => still.segmentSlug === 'story-1').label,
      subject: planned.stills.find((still) => still.segmentSlug === 'story-1').subject,
      status: 'approved',
      public_url: 'https://example.test/mexico.png',
    },
    {
      id: 'story-6-0',
      segment_slug: 'story-6',
      image_index: 0,
      label: 'Adult Character Meetings',
      subject: 'Adult Character Meetings',
      status: 'ready',
      public_url: 'https://example.test/characters.png',
    },
    {
      id: 'story-6-1',
      segment_slug: 'story-6',
      image_index: 1,
      label: 'Adult Character Meet Guide',
      subject: 'Adult Character Meet Guide',
      status: 'failed',
      public_url: null,
    },
  ];
  const { items, removed } = reconcileStillsBoardItems(existing, planned.stills);
  assert.equal(items.some((item) => /Adult Character/i.test(item.label)), false);
  assert.ok(removed.some((item) => /Adult Character Meetings/.test(item.label)));
  assert.ok(removed.some((item) => /Adult Character Meet Guide/.test(item.label)));
  const kept = items.find((item) => item.public_url === 'https://example.test/mexico.png');
  assert.equal(kept.status, 'approved');
});

test('saving a revised script reconciles the stills board without generating images', async () => {
  const store = createMemoryStore();
  const show = await store.getShow('florida-buzz-disney');
  const episode = await store.createEpisode(show.id, {
    title: 'Revise',
    slug: 'revise',
  });
  for (const source of SOURCES) await store.addSource(episode.id, source);
  await store.updateEpisode(episode.id, { script_text: SCRIPT });
  const planned = planStillsFromScript({ scriptText: SCRIPT, sources: SOURCES });
  const mexico = planned.stills.find((still) => still.segmentSlug === 'story-1');
  await store.updateEpisode(episode.id, {
    outline_json: {
      youtube_stills: {
        status: 'ready_for_review',
        items: [
          {
            id: 'story-1-0',
            segment_slug: 'story-1',
            image_index: 0,
            label: mexico.label,
            subject: mexico.subject,
            status: 'approved',
            public_url: 'https://example.test/mexico.png',
          },
          {
            id: 'story-6-0',
            segment_slug: 'story-6',
            image_index: 0,
            label: 'Adult Character Meetings',
            subject: 'Adult Character Meetings',
            status: 'failed',
            public_url: null,
          },
        ],
      },
    },
  });
  const fresh = await store.getEpisodeById(episode.id);
  const sources = await store.listSources(episode.id);
  const { removed } = await reconcileEpisodeStillsBoard(store, fresh, sources);
  const board = getStillsBoard(await store.getEpisodeById(episode.id));
  assert.ok(removed.some((item) => item.label === 'Adult Character Meetings'));
  assert.equal(board.items.some((item) => /Adult Character/.test(item.label)), false);
  assert.equal(board.items.find((item) => item.public_url === 'https://example.test/mexico.png')?.status, 'approved');
});

test('current episode narration cannot plan adult character stills', () => {
  const script = `=== SEGMENT: open ===
Geno: Welcome to the Florida Buzz Disney Podcast. Let's go.
Geno: Today the Mexico pyramid looks fresher, Festival of the Lion King has a permit, holiday souvenirs are moving beyond nighttime events, a BoardWalk late-night hour is trimmed, another Star Tours permit, and construction near Magic Kingdom.
=== SEGMENT: story-1 ===
Geno: The scaffolding has come down from the Mexico Pavilion pyramid at Epcot. The blue details look brighter.
=== SEGMENT: story-2 ===
Geno: Disney filed a construction permit for Festival of the Lion King at Animal Kingdom. The show is still open.
Geno: Tropical Americas is taking shape, there is a new carousel project, and another permit for electrical work near the former Boneyard site.
=== SEGMENT: story-3 ===
Geno: Disney also filed another construction permit for Star Tours at Hollywood Studios.
=== SEGMENT: midroll ===
Geno: Undercover Tourist is a Florida Buzz partner.
=== SEGMENT: story-4 ===
Geno: Several holiday popcorn buckets, sippers, and straw clips are now sold to daytime guests.
=== SEGMENT: story-5 ===
Geno: Minnie's holiday dine breakfast is back at Hollywood and Vine. It costs less than other Disney World character meals.
=== SEGMENT: story-6 ===
Geno: Hurly-Burly at Disney's BoardWalk will close at midnight starting January 4, 2027. The adults-only live music period will be one hour shorter.
=== SEGMENT: story-7 ===
Geno: The building beside the Haunted Mansion is getting new blue paint. The Haunted Mansion Carriage House area has been part of a lot of attention lately.
=== SEGMENT: story-8 ===
Geno: Near Magic Kingdom, foundation work appears to be advancing at a two-building Imagineering complex with steel staged at the location.
=== SEGMENT: close ===
Geno: That's the Disney World Roundup for today. Like and subscribe.`;
  const sources = [
    { title: 'Scaffolding Comes Down at EPCOT’s Mexico Pavilion Pyramid', summary: 'Exterior scaffolding is gone, revealing refreshed painted details on the Mexico Pavilion pyramid.', included: true },
    { title: 'Disney Files Construction Permit for Lion King Theater', summary: 'A new permit covers construction work at Disney’s Animal Kingdom theater, though no show closure has been announced.', included: true },
    { title: 'Holiday Disney Souvenirs Expand to Daytime Sales at Disney World', summary: 'Several holiday popcorn buckets, sippers and straw clips are now sold to daytime guests across Walt Disney World.', included: true },
    { title: 'Minnie’s Holiday Dine Breakfast: What to Know Before Booking', summary: 'The Hollywood Studios character breakfast costs less than other Disney World character meals, but food quality is a key tradeoff.', included: true },
    { title: 'Hurly-Burly at Disney’s BoardWalk Will Close at Midnight', summary: 'The BoardWalk lounge’s adults-only live-music period will be one hour shorter beginning Jan. 4, 2027.', included: true },
    { title: 'A Grown-Up’s Guide to Meeting Disney Characters', summary: 'Simple etiquette can help adult guests enjoy character greetings at Disney parks without overthinking the moment.', included: true },
    { title: 'Haunted Mansion Carriage House Gets New Blue Paint at Magic Kingdom', summary: 'The building beside The Haunted Mansion is being repainted as work continues near a future Frontierland pathway.', included: true },
    { title: 'Steel Staged at New Imagineering Office Site Near Magic Kingdom', summary: 'Foundation work appears to be advancing on a two-building Imagineering complex near Magic Kingdom.', included: true },
    { title: 'Disney Explains Queue Re-Entry and Meet-Up at Its Parks', summary: 'Disney’s alternative queue accommodations require Cast Member help when guests leave a line or join their waiting party.', included: true },
    { title: 'Pandora Jewelry Counter Expands at Disney’s Animal Kingdom', summary: 'Island Mercantile has added a larger Pandora jewelry counter.', included: true },
    { title: 'Disney Files Another Star Tours Permit at Hollywood Studios', summary: 'The new permit covers construction work at the Star Wars attraction.', included: true },
    { title: 'Permit Filed for Electrical Work Near Animal Kingdom’s New Carousel', summary: 'A new permit points to more electrical work at the former Boneyard site as Tropical Americas takes shape.', included: true },
    { title: 'Disney World Hotel Room Upgrades: Online vs. Check-In', summary: 'When to formally modify your Disney Resort reservation.', included: true },
    { title: 'When a holiday flight change threatens a date-specific Disney plan, would you prioritize reaching Orlando sooner or preserving the original park day?', summary: 'Weather-related airline disruptions can affect connecting flights and a date-specific park plan.', included: true },
    { title: 'When planning a Walt Disney World day, would you still choose Starbucks at EPCOT after these price increases or opt for another coffee stop?', summary: 'Several Starbucks drinks increased in price across Walt Disney World.', included: true },
    { title: 'Transportation preferences around the resorts', summary: 'Buses, Skyliner, monorail, walking, and rideshare around the resorts.', included: true },
  ];
  const planned = planStillsFromScript({ scriptText: script, sources });
  const blob = planned.stills.map((still) => `${still.segmentSlug} ${still.label} ${still.sourceTitle} ${still.passage}`).join('\n');
  assert.doesNotMatch(blob, /Grown-Up|Meeting Disney Characters|Adult Character|Starbucks|Pandora|flight change|Hotel Room|Queue Re-Entry|Transportation preferences/i);
  assert.match(blob, /Star Tours/);
  assert.match(blob, /popcorn|sippers|Souvenirs/i);
  assert.match(blob, /Haunted Mansion/);
  assert.match(blob, /Imagineering/);
  assert.match(blob, /Hurly-Burly/);
  assert.deepEqual(
    [...new Set(planned.stills.map((still) => still.segmentSlug))],
    ['story-1', 'story-2', 'story-3', 'story-4', 'story-5', 'story-6', 'story-7', 'story-8']
  );
  assert.ok(planned.stills.every((still) => still.passage && still.segmentSlug));
  const excluded = excludedSources(script, sources).map((source) => source.title);
  assert.ok(excluded.some((title) => /Meeting Disney Characters/.test(title)));
  assert.ok(excluded.some((title) => /Starbucks/.test(title)));
  const story2 = [...new Set(planned.stills.filter((still) => still.segmentSlug === 'story-2').map((still) => still.sourceTitle))];
  assert.ok(story2.some((title) => /Lion King/.test(title)));
  assert.ok(story2.some((title) => /Carousel/.test(title)));
  assert.equal(story2.some((title) => /Hurly-Burly|Star Tours/.test(title)), false);
});

test('reconcile keeps an approved still when its subject moves to a later segment', () => {
  const planned = planStillsFromScript({ scriptText: SCRIPT, sources: SOURCES });
  const holiday = planned.stills.find((still) => /popcorn|sippers|Souvenirs/i.test(`${still.label} ${still.sourceTitle} ${still.passage}`));
  const { items, removed } = reconcileStillsBoardItems([
    {
      id: 'story-3-0',
      segment_slug: 'story-3',
      image_index: 0,
      label: holiday.label,
      subject: holiday.subject,
      source_title: holiday.sourceTitle,
      status: 'approved',
      public_url: 'https://example.test/holiday.png',
    },
    {
      id: 'story-6-0',
      segment_slug: 'story-6',
      image_index: 0,
      label: 'Adult Character Meetings',
      subject: 'Adult Character Meetings',
      status: 'ready',
      public_url: 'https://example.test/characters.png',
    },
  ], planned.stills);
  const kept = items.find((item) => item.public_url === 'https://example.test/holiday.png');
  assert.equal(kept.status, 'approved');
  assert.equal(kept.segment_slug, holiday.segmentSlug);
  assert.equal(items.some((item) => /Adult Character/.test(item.label)), false);
  assert.ok(removed.some((item) => item.label === 'Adult Character Meetings'));
});

test('opening a stale review board drops obsolete stills without generating images', async () => {
  const store = createMemoryStore();
  const show = await store.getShow('florida-buzz-disney');
  const episode = await store.createEpisode(show.id, {
    title: 'Stale board',
    slug: 'stale-board',
  });
  for (const source of SOURCES) await store.addSource(episode.id, source);
  await store.updateEpisode(episode.id, { script_text: SCRIPT });
  const planned = planStillsFromScript({ scriptText: SCRIPT, sources: SOURCES });
  const mexico = planned.stills.find((still) => still.segmentSlug === 'story-1');
  await store.updateEpisode(episode.id, {
    outline_json: {
      youtube_stills: {
        status: 'ready_for_review',
        items: [
          {
            id: 'story-1-0',
            segment_slug: 'story-1',
            image_index: 0,
            label: mexico.label,
            subject: mexico.subject,
            status: 'approved',
            public_url: 'https://example.test/mexico.png',
          },
          {
            id: 'story-6-0',
            segment_slug: 'story-6',
            image_index: 0,
            label: 'Adult Character Meetings',
            subject: 'Adult Character Meetings',
            status: 'failed',
            public_url: null,
          },
        ],
      },
    },
  });
  const fresh = await store.getEpisodeById(episode.id);
  const sources = await store.listSources(episode.id);
  const { board, removed } = await reconcileIdleStillsBoard(store, fresh, sources);
  assert.ok(removed.some((item) => item.label === 'Adult Character Meetings'));
  assert.equal(board.items.some((item) => /Adult Character/.test(item.label)), false);
  assert.equal(board.items.find((item) => item.public_url === 'https://example.test/mexico.png')?.status, 'approved');
  const admin = require('node:fs').readFileSync(require('node:path').join(__dirname, '../lib/podcasts/routerAdmin.js'), 'utf8');
  assert.match(admin, /reconcileIdleStillsBoard/);
});

test('topic planner cannot reintroduce an excluded article from model output', async () => {
  const topics = await planTopicVisuals({
    episode: { title: 'Tuesday', script_text: SCRIPT },
    sources: SOURCES,
    aiText: {
      generateText: async () => JSON.stringify({
        topics: [
          { slug: 'story-1', title: 'Mexico Pavilion', prompts: ['pyramid'] },
          { slug: 'story-2', title: 'Lion King Theater', prompts: ['theater'] },
          { slug: 'story-3', title: 'Adult Character Meetings', prompts: ['character greeting'] },
        ],
      }),
    },
  });
  assert.equal(topics.some((topic) => /Adult Character|Meeting Disney/i.test(topic.title)), false);
  assert.match(topics.find((topic) => topic.slug === 'story-3').title, /Holiday|Souvenir|Popcorn|Disney/i);
});
