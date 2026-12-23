'use strict';

const crypto = require('crypto');
const { SEGMENT_MARKER_RE, formatScriptForTts } = require('./script');

const AUDIO_TAG_RE = /\[[a-z][a-z0-9 ,'-]{0,40}\]/gi;
const DEFAULT_IMAGES_PER_TOPIC = 2;

function plainSpeech(value) {
  return formatScriptForTts(String(value || ''), { keepSpeakerPrefix: false })
    .replace(AUDIO_TAG_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function wordCount(value) {
  return plainSpeech(value).split(/\s+/).filter(Boolean).length;
}

function parseMarkedSegments(scriptText) {
  const lines = String(scriptText || '').split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const segments = [];
  let slug = 'open';
  let bucket = [];
  const flush = () => {
    if (!bucket.length) return;
    segments.push({ slug, text: bucket.join('\n'), words: wordCount(bucket.join('\n')) });
    bucket = [];
  };
  for (const line of lines) {
    const match = line.match(SEGMENT_MARKER_RE);
    if (match) {
      flush();
      slug = match[1].toLowerCase();
    } else {
      bucket.push(line);
    }
  }
  flush();
  return segments;
}

function splitNamedOpen(segment) {
  const text = String(segment?.text || '');
  const match = /\blet['’]?s go\b[.!]?/i.exec(text);
  if (!match) return { introText: text, agendaText: '', introWords: wordCount(text), agendaWords: 0 };
  const cut = match.index + match[0].length;
  const introText = text.slice(0, cut);
  const agendaText = text.slice(cut);
  return { introText, agendaText, introWords: wordCount(introText), agendaWords: wordCount(agendaText) };
}

function cleanTitle(value, fallback = 'Disney World Update') {
  const text = plainSpeech(value)
    .replace(/^(today|first|next|now|so|okay|all right)[,:-]?\s+/i, '')
    .split(/[.!?]/)[0]
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return fallback;
  return text.split(' ').slice(0, 11).join(' ');
}

const SPOKEN_OPENER = /^(let'?s|today|so|okay|ok|all right|now|first|next|well|we|i|this|there|here|and)\b/i;
const TRAILING_HEADLINE_WORD = /^(a|an|and|at|for|from|in|of|on|the|to|with)$/i;

function clipHeadline(value, maxWords = 6) {
  const raw = String(value || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .split(/[:|]|\s+-\s+/)[0]
    .replace(/[.!?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const words = raw.split(' ').filter(Boolean).slice(0, Math.max(1, maxWords));
  while (words.length > 1 && TRAILING_HEADLINE_WORD.test(words[words.length - 1])) words.pop();
  return words.join(' ');
}

/** On-screen story title: a short headline, never the host's opening sentence. */
function storyHeadline(value, fallback = '') {
  const text = clipHeadline(value, 6);
  const words = text.split(' ').filter(Boolean);
  if (words.length < 2 || words.length > 6) return fallback;
  if (text.length > 42) return fallback;
  if (SPOKEN_OPENER.test(text)) return fallback;
  if (/[,:;]/.test(text)) return fallback;
  return text;
}

function sourceStoryTitle(source, fallback = 'Disney World Update') {
  const titled = storyHeadline(source && source.title, '') || clipHeadline(source && source.title, 5);
  if (!titled || SPOKEN_OPENER.test(titled) || titled.length > 42) return fallback;
  return titled;
}

function defaultTopic(segment, index) {
  return {
    slug: segment.slug,
    title: `Disney World Update ${index + 1}`,
    description: '',
    category: 'disney-world-news',
  };
}

/** Stable across re-runs — do not hash prompt text (AI prompts change wording every time). */
function stableVisualKey({ episodeId = 'episode', segmentSlug = 'story', index = 0 } = {}) {
  const raw = `${episodeId}|${segmentSlug}|${Number(index) || 0}`.toLowerCase();
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 20);
}

function allocateDurations({
  segments,
  totalSeconds,
  introSeconds = 8.3,
  topicMeta = [],
  segmentDurationsBySlug = null,
} = {}) {
  if (!segments.length) return [];
  const safeTotal = Math.max(1, Number(totalSeconds) || 1);
  const bodySeconds = Math.max(1, safeTotal - Math.max(0, Number(introSeconds) || 0));
  const timedLookup =
    segmentDurationsBySlug && typeof segmentDurationsBySlug === 'object'
      ? segmentDurationsBySlug
      : null;
  const hasTimed = Boolean(
    timedLookup
      && segments.every((segment) => Number(timedLookup[segment.slug]) > 0)
  );
  const timedSum = hasTimed
    ? segments.reduce((sum, segment) => sum + Number(timedLookup[segment.slug]), 0)
    : 0;
  const totalWords = Math.max(1, segments.reduce((sum, segment) => sum + Math.max(1, segment.words), 0));
  return segments.map((segment, index) => {
    const metadata = topicMeta.find((topic) => topic && topic.slug === segment.slug);
    let durationSeconds;
    if (hasTimed) {
      // Prefer real TTS section lengths (scaled to the body window after the bumper).
      durationSeconds = bodySeconds * (Number(timedLookup[segment.slug]) / timedSum);
    } else {
      durationSeconds = bodySeconds * (Math.max(1, segment.words) / totalWords);
    }
    return {
      ...segment,
      ...(metadata || defaultTopic(segment, index)),
      durationSeconds,
      durationSource: hasTimed ? 'audio_section' : 'word_estimate',
    };
  });
}

function stillDurationWeights(stills) {
  return stills.map((still) => Math.max(1, plainSpeech(still.passage || still.caption || '').split(/\s+/).filter(Boolean).length));
}

function buildScenePlan({
  scriptText,
  totalSeconds,
  bumperSeconds = 8.3,
  topicMeta = [],
  imagesPerTopic = DEFAULT_IMAGES_PER_TOPIC,
  episodeId = 'episode',
  segmentDurationsBySlug = null,
  stillPlan = null,
  sources = [],
} = {}) {
  const segments = parseMarkedSegments(scriptText);
  if (!segments.length) throw new Error('Podcast script has no usable segments');
  const planned = stillPlan && Array.isArray(stillPlan.stills)
    ? stillPlan
    : require('./stillsScriptPlan').planStillsFromScript({
      scriptText,
      sources,
      imagesPerTopic,
    });
  const plannedTopics = Array.isArray(planned.topics) && planned.topics.length ? planned.topics : topicMeta;
  const timed = allocateDurations({
    segments,
    totalSeconds,
    introSeconds: bumperSeconds,
    topicMeta: plannedTopics,
    segmentDurationsBySlug,
  });
  const scenes = [];
  // Keep one continuous cover through bumper + “Let’s go” so the train-horn outro
  // does not fade the same artwork off and back on.
  let coverSeconds = Math.max(0, Number(bumperSeconds) || 0);

  timed.forEach((segment, index) => {
    if (index === 0 || segment.slug === 'open') {
      const split = splitNamedOpen(segment);
      const words = Math.max(1, split.introWords + split.agendaWords);
      const introDuration = segment.durationSeconds * (Math.max(1, split.introWords) / words);
      coverSeconds += introDuration;
      if (coverSeconds > 0) {
        scenes.push({ kind: 'cover', durationSeconds: coverSeconds, label: 'Florida Buzz intro' });
        coverSeconds = 0;
      }
      if (split.agendaWords > 0) {
        scenes.push({ kind: 'agenda', durationSeconds: Math.max(1, segment.durationSeconds - introDuration), label: 'Today’s topics' });
      }
      return;
    }

    // Midroll audio is the Undercover Tourist partner beat — never show Like & Subscribe there.
    // Keep the polished Like & Subscribe card for close/outro only.
    if (/^(midroll|partner)\b/.test(segment.slug)) {
      scenes.push({
        kind: 'partner',
        durationSeconds: segment.durationSeconds,
        label: segment.title || 'Undercover Tourist',
        segmentSlug: segment.slug,
      });
      return;
    }
    if (/^(close|outro)\b/.test(segment.slug)) {
      scenes.push({
        kind: 'brand',
        durationSeconds: segment.durationSeconds,
        label: segment.title,
        segmentSlug: segment.slug,
      });
      return;
    }

    const plannedStills = (planned.stills || []).filter((still) => still.segmentSlug === segment.slug);
    const fallbackPrompts = Array.isArray(segment.prompts) ? segment.prompts.filter(Boolean) : [];
    const stills = plannedStills.length
      ? plannedStills
      : Array.from({ length: Math.max(1, Math.min(3, Number(imagesPerTopic) || DEFAULT_IMAGES_PER_TOPIC)) }, (_, i) => ({
        segmentSlug: segment.slug,
        imageIndex: i,
        label: segment.title,
        subject: segment.title,
        passage: splitCaptionChunks(plainSpeech(segment.text), Number(imagesPerTopic) || DEFAULT_IMAGES_PER_TOPIC)[i] || '',
        prompt: fallbackPrompts[i] || '',
        category: segment.category,
      }));
    const weights = stillDurationWeights(stills);
    const weightSum = weights.reduce((sum, weight) => sum + weight, 0) || stills.length;
    stills.forEach((still, i) => {
      const stillDuration = segment.durationSeconds * (weights[i] / weightSum);
      const prompt =
        still.prompt ||
        fallbackPrompts[i] ||
        `Cinematic photorealistic editorial travel photograph of ${still.label || segment.title} at Walt Disney World, ` +
          `immersive eye-level view, bright Florida daylight, strong foreground subject, no text or logos`;
      const caption = still.passage || still.caption || '';
      const captionBeats = captionBeatsFromSpeech(caption, stillDuration);
      scenes.push({
        kind: 'topic',
        durationSeconds: stillDuration,
        label: still.label || segment.title,
        subject: still.subject || still.label || segment.title,
        description: segment.description || '',
        category: still.category || segment.category,
        prompt,
        caption,
        passage: caption,
        captionBeats,
        imageIndex: Number(still.imageIndex) || i,
        visualKey: stableVisualKey({ episodeId, segmentSlug: segment.slug, index: Number(still.imageIndex) || i }),
        segmentSlug: segment.slug,
        sourceTitle: still.sourceTitle || '',
      });
    });
  });
  if (coverSeconds > 0) {
    scenes.unshift({ kind: 'cover', durationSeconds: coverSeconds, label: 'Florida Buzz intro' });
  }
  return {
    scenes,
    topics: timed.filter((segment) => !/^(open|midroll|partner|close|outro)/.test(segment.slug)),
    stillPlan: planned,
  };
}

/** Split spoken story text across stills — keep every word (no truncate). */
function splitCaptionChunks(speech, count = 2) {
  const words = plainSpeech(speech).split(/\s+/).filter(Boolean);
  const parts = Math.max(1, Number(count) || 1);
  if (!words.length) return Array.from({ length: parts }, () => '');
  const size = Math.ceil(words.length / parts);
  return Array.from({ length: parts }, (_, index) =>
    words.slice(index * size, index * size + size).join(' ')
  );
}

/**
 * Timed caption beats so on-screen text advances with spoken words
 * instead of freezing one long line for the whole still.
 */
function captionBeatsFromSpeech(speech, durationSeconds, {
  maxWordsPerBeat = 18,
  maxCharsPerBeat = 120,
  minBeatSeconds = 2.2,
} = {}) {
  const duration = Math.max(0.8, Number(durationSeconds) || 1);
  const words = plainSpeech(speech).split(/\s+/).filter(Boolean);
  if (!words.length) return [{ text: '', start: 0, end: duration }];

  const texts = [];
  let cur = [];
  const flush = () => {
    if (!cur.length) return;
    texts.push(cur.join(' '));
    cur = [];
  };
  for (const word of words) {
    const next = cur.length ? `${cur.join(' ')} ${word}` : word;
    if (cur.length && (cur.length >= maxWordsPerBeat || next.length > maxCharsPerBeat)) {
      flush();
      cur = [word];
    } else {
      cur.push(word);
    }
  }
  flush();

  const weights = texts.map((text) => Math.max(1, text.split(/\s+/).length));
  const weightSum = weights.reduce((sum, w) => sum + w, 0);
  let t = 0;
  const beats = texts.map((text, index) => {
    const start = t;
    let end = index === texts.length - 1
      ? duration
      : Math.min(duration, t + (weights[index] / weightSum) * duration);
    if (index < texts.length - 1 && end - start < minBeatSeconds) {
      end = Math.min(duration, start + minBeatSeconds);
    }
    t = end;
    return { text, start, end };
  });
  if (beats.length) beats[beats.length - 1].end = duration;
  return beats;
}

module.exports = {
  DEFAULT_IMAGES_PER_TOPIC,
  allocateDurations,
  buildScenePlan,
  captionBeatsFromSpeech,
  cleanTitle,
  sourceStoryTitle,
  storyHeadline,
  parseMarkedSegments,
  plainSpeech,
  splitCaptionChunks,
  splitNamedOpen,
  stableVisualKey,
  stillDurationWeights,
  wordCount,
};
