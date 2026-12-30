'use strict';

const crypto = require('crypto');
const { SEGMENT_MARKER_RE, formatScriptForTts } = require('./script');
const { endsClause, endsSentence, splitSpeech, wordsOf } = require('./speechSplit');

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
  return stills.map((still) => Math.max(1, speechWeight(still.passage || still.caption || '')));
}

/** Approximate spoken length: characters plus a pause after punctuation. */
function wordWeight(word) {
  const letters = String(word || '').replace(/[^\p{L}\p{N}]/gu, '').length || 1;
  return letters + 1 + (endsSentence(word) ? 6 : endsClause(word) ? 2 : 0);
}

function speechWeight(text) {
  return wordsOf(text).reduce((sum, word) => sum + wordWeight(word), 0);
}

/** Give each still its own contiguous slice of the segment, in order. */
function captionSlices(stills, speech) {
  const slices = stills.map((still) => wordsOf(still.passage || still.caption || '').join(' '));
  if (slices.every(Boolean) && slices.join(' ') === wordsOf(speech).join(' ')) return slices;
  return splitSpeech(speech, stills.length);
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
  alignment = null,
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
  const plannedTopics = Array.isArray(planned.topics) && planned.topics.length
    ? planned.topics.map((topic) => {
      const meta = (topicMeta || []).find((entry) => entry && entry.slug === topic.slug && entry.fromBrief);
      return meta
        ? { ...topic, title: meta.title || topic.title, description: meta.description || '' }
        : topic;
    })
    : topicMeta;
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
  let clock = coverSeconds;

  timed.forEach((segment, index) => {
    const segmentStart = clock;
    clock += segment.durationSeconds;
    if (index === 0 || segment.slug === 'open') {
      const split = splitNamedOpen(segment);
      const words = Math.max(1, split.introWords + split.agendaWords);
      let introDuration = segment.durationSeconds * (Math.max(1, split.introWords) / words);
      const openTimes = alignment?.segments?.[segment.slug];
      if (openTimes && split.agendaWords > 0 && openTimes[split.introWords] != null) {
        introDuration = Math.min(Math.max(0.5, segment.durationSeconds - 1), Math.max(0.5, openTimes[split.introWords] - segmentStart));
      }
      if (split.agendaWords > 0 && segment.durationSeconds > 2) {
        introDuration = Math.min(introDuration, segment.durationSeconds - 1);
      }
      coverSeconds += introDuration;
      if (coverSeconds > 0) {
        scenes.push({ kind: 'cover', durationSeconds: coverSeconds, label: 'Florida Buzz intro' });
        coverSeconds = 0;
      }
      if (split.agendaWords > 0) {
        scenes.push({ kind: 'agenda', durationSeconds: Math.max(0.1, segment.durationSeconds - introDuration), label: 'Today’s topics' });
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

    const speech = plainSpeech(segment.text);
    const plannedStills = (planned.stills || []).filter((still) => still.segmentSlug === segment.slug);
    const fallbackPrompts = Array.isArray(segment.prompts) ? segment.prompts.filter(Boolean) : [];
    const stills = plannedStills.length
      ? plannedStills
      : splitSpeech(speech, Math.max(1, Math.min(3, Number(imagesPerTopic) || DEFAULT_IMAGES_PER_TOPIC)))
        .filter(Boolean)
        .map((passage, i) => ({
          segmentSlug: segment.slug,
          imageIndex: i,
          label: segment.title,
          subject: segment.title,
          passage,
          story: speech,
          prompt: fallbackPrompts[i] || '',
          category: segment.category,
        }));
    const slices = captionSlices(stills, speech);
    const weights = stillDurationWeights(slices.map((passage) => ({ passage })));
    const weightSum = weights.reduce((sum, weight) => sum + weight, 0) || stills.length;
    const wordTimes = alignment?.segments?.[segment.slug];
    const aligned = Array.isArray(wordTimes) && wordTimes.length === wordsOf(speech).length;
    const offsets = [];
    slices.reduce((offset, slice) => { offsets.push(offset); return offset + wordsOf(slice).length; }, 0);
    const starts = [];
    let cursor = segmentStart;
    stills.forEach((_, i) => {
      starts.push(aligned && i > 0 ? wordTimes[offsets[i]] : cursor);
      cursor += segment.durationSeconds * (weights[i] / weightSum);
    });
    starts.push(segmentStart + segment.durationSeconds);

    stills.forEach((still, i) => {
      const stillStart = starts[i];
      const stillDuration = Math.max(0.1, starts[i + 1] - stillStart);
      const prompt = still.prompt || fallbackPrompts[i] || '';
      const caption = slices[i];
      const localTimes = aligned
        ? wordTimes.slice(offsets[i], offsets[i] + wordsOf(caption).length).map((t) => Math.max(0, t - stillStart))
        : null;
      const captionBeats = captionBeatsFromSpeech(caption, stillDuration, { wordTimes: localTimes });
      scenes.push({
        kind: 'topic',
        durationSeconds: stillDuration,
        label: still.label || segment.title,
        subject: still.subject || still.label || segment.title,
        planLabel: still.planLabel || still.label || segment.title,
        description: segment.description || '',
        category: still.category || segment.category,
        prompt,
        caption,
        passage: caption,
        story: still.story || speech,
        storyKey: still.storyKey || '',
        briefKey: still.briefKey || still.storyKey || '',
        shotIndex: Number(still.shotIndex ?? still.imageIndex) || 0,
        storySources: still.storySources || [],
        briefPassages: still.briefPassages || [],
        captionBeats,
        imageIndex: Number(still.imageIndex) || i,
        visualKey: stableVisualKey({ episodeId, segmentSlug: segment.slug, index: Number(still.imageIndex) || i }),
        segmentSlug: segment.slug,
        sourceTitle: still.sourceTitle || '',
        sourceUrl: still.sourceUrl || '',
        storyImageUrl: still.storyImageUrl || '',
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
 * Timed caption beats so on-screen text advances with spoken words.
 * `wordTimes` holds one start time per word, relative to the still.
 */
function captionBeatsFromSpeech(speech, durationSeconds, {
  maxWordsPerBeat = 18,
  maxCharsPerBeat = 120,
  wordTimes = null,
} = {}) {
  const duration = Math.max(0.1, Number(durationSeconds) || 1);
  const words = wordsOf(plainSpeech(speech));
  if (!words.length) return [{ text: '', start: 0, end: duration }];

  const groups = [];
  let begin = 0;
  while (begin < words.length) {
    let end = begin;
    let chars = 0;
    while (end < words.length && end - begin < maxWordsPerBeat) {
      const next = chars + (chars ? 1 : 0) + words[end].length;
      if (end > begin && next > maxCharsPerBeat) break;
      chars = next;
      end += 1;
      if (end - begin >= 6 && endsSentence(words[end - 1])) break;
    }
    // Prefer breaking at a clause boundary over cutting mid-phrase.
    if (end < words.length && !endsSentence(words[end - 1]) && !endsClause(words[end - 1])) {
      for (let i = end - 1; i >= begin + 6; i -= 1) {
        if (endsClause(words[i]) || endsSentence(words[i])) { end = i + 1; break; }
      }
    }
    // Avoid leaving a one- or two-word tail on its own plate.
    const tail = words.length - end;
    if (tail > 0 && tail <= 3 && end - begin > 8 && !endsSentence(words[end - 1])) end -= 4 - tail;
    groups.push({ begin, end, text: words.slice(begin, end).join(' ') });
    begin = end;
  }

  let times = Array.isArray(wordTimes) && wordTimes.length === words.length ? wordTimes : null;
  if (!times) {
    const total = words.reduce((sum, w) => sum + wordWeight(w), 0) || 1;
    let acc = 0;
    times = words.map((w) => {
      const t = (acc / total) * duration;
      acc += wordWeight(w);
      return t;
    });
  }
  const beats = groups.map((group, index) => ({
    text: group.text,
    start: index === 0 ? 0 : Math.min(duration, Math.max(0, times[group.begin])),
    end: duration,
  }));
  for (let i = 1; i < beats.length; i += 1) {
    beats[i].start = Math.max(beats[i].start, beats[i - 1].start);
    beats[i - 1].end = beats[i].start;
  }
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
  speechWeight,
  stillDurationWeights,
  wordWeight,
  wordCount,
};
