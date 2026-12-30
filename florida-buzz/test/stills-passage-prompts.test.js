'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { planStillsFromScript } = require('../lib/podcasts/stillsScriptPlan');
const { planTopicVisuals } = require('../lib/podcasts/videoPipeline');
const {
  buildSpecificSubjectPrompt,
  passageSceneDirection,
  promptFitsPassage,
} = require('../lib/podcasts/videoVisuals');

const STORY3_PASSAGE =
  'Animal Kingdom is staying open later in January, and the nighttime safari is part of those evening hours.';

const SCRIPT = `=== SEGMENT: story-3 ===
Geno: ${STORY3_PASSAGE}
=== SEGMENT: story-4 ===
Geno: Lightning Lane Premier Pass sold out through New Year's, so standby waits matter more.
=== SEGMENT: story-5 ===
Geno: The Christmas Day Parade returns with a 2026 performance lineup at Magic Kingdom.`;

const SOURCES = [
  {
    title: 'Magic Kingdom, Animal Kingdom Add January Evening Hours',
    source_kind: 'article',
    included: true,
  },
  {
    title: 'Animal Kingdom Extends Twilight Tales Safari Nights in January',
    source_kind: 'article',
    included: true,
  },
  {
    title: 'Disney World Premier Pass Sells Out Through New Year’s',
    source_kind: 'article',
    included: true,
  },
  {
    title: 'Disney’s Christmas Day Parade Returns With 2026 Performance Lineup',
    source_kind: 'article',
    included: true,
  },
];

test('a story-3 Animal Kingdom evening safari passage cannot be planned as entrance turnstiles', async () => {
  const planned = planStillsFromScript({ scriptText: SCRIPT, sources: SOURCES });
  const story3 = planned.stills.filter((still) => still.segmentSlug === 'story-3');
  assert.ok(story3.length);
  for (const still of story3) {
    const text = `${still.label} ${still.prompt} ${still.passage}`;
    assert.match(still.passage, /Animal Kingdom|safari|evening hours/i);
    assert.match(still.prompt, /safaris? at Disney's Animal Kingdom/i);
    assert.match(still.prompt, /evening|nighttime/i);
    assert.doesNotMatch(text, /turnstile|ticket entrance|entrance gates/i);
  }

  const mismatched = buildSpecificSubjectPrompt({
    label: 'Disney World Premier Pass Sells Out',
    prompt: 'Walt Disney World ticket entrance gates turnstiles',
    narration: STORY3_PASSAGE,
  });
  assert.match(mismatched, /Animal Kingdom safari/i);
  assert.doesNotMatch(mismatched, /hero subject is exactly: Walt Disney World ticket entrance gates turnstiles/i);
  assert.equal(
    promptFitsPassage('Photorealistic view of Magic Kingdom entrance turnstiles', STORY3_PASSAGE),
    false
  );

  const topics = await planTopicVisuals({
    episode: { title: 'Holiday debate', script_text: SCRIPT },
    sources: SOURCES,
    aiText: {
      generateText: async () => JSON.stringify({
        topics: [{
          slug: 'story-3',
          title: 'Entrance turnstiles',
          prompts: [
            'Magic Kingdom entrance ticket gates and turnstiles',
            'Magic Kingdom entrance ticket gates and turnstiles',
          ],
        }],
      }),
    },
  });
  const plannedTopic = topics.find((topic) => topic.slug === 'story-3');
  assert.ok(plannedTopic);
  assert.equal(plannedTopic.prompts.some((prompt) => /turnstile|ticket gates/i.test(prompt)), false);
  assert.match(plannedTopic.prompts.join(' '), /safaris? at Disney's Animal Kingdom/i);
});

test('premier pass and Christmas parade prompts ask for a plainer park scene', () => {
  const planned = planStillsFromScript({ scriptText: SCRIPT, sources: SOURCES });
  const premier = planned.stills.find((still) => still.segmentSlug === 'story-4');
  const parade = planned.stills.find((still) => still.segmentSlug === 'story-5');
  assert.ok(premier && parade);

  assert.match(premier.prompt, /No posed people, crowds/);
  assert.doesNotMatch(premier.prompt, /turnstile|identifiable guests posing/i);
  assert.doesNotMatch(premier.prompt, /Narration segment/);

  assert.match(parade.prompt, /parade/i);
  assert.match(parade.prompt, /Magic Kingdom/);
  assert.match(parade.prompt, /costumes, or characters/);
  assert.doesNotMatch(parade.prompt, /costume lineup|character performers as the hero/i);

  const rejectedPremier = buildSpecificSubjectPrompt({
    label: premier.label,
    narration: premier.passage,
    prompt: premier.prompt,
  });
  assert.match(rejectedPremier, /plain, uncrowded|without a crowd/i);
  assert.match(rejectedPremier, /No crowds of identifiable guests/);
  assert.match(rejectedPremier, /Narration segment being illustrated/);

  const rejectedParade = buildSpecificSubjectPrompt({
    label: parade.label,
    narration: parade.passage,
    prompt: parade.prompt,
  });
  assert.match(rejectedParade, /parade-route street scene/i);
  assert.match(rejectedParade, /No costumes, characters, or performers as the central subject/);
  assert.match(
    passageSceneDirection({ passage: STORY3_PASSAGE, label: 'Disney World Premier Pass Sells Out' }),
    /Animal Kingdom safari/
  );
});
