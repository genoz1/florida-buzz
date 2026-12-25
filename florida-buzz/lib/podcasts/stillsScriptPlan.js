'use strict';

/**
 * Plan YouTube stills from the finalized podcast script.
 * Research articles and candidate sources may label a subject only after
 * that subject is actually discussed in the narration.
 */

const { parseMarkedSegments, plainSpeech, storyHeadline, sourceStoryTitle } = require('./videoPlan');

function clipHeadline(value, maxWords = 6) {
  const words = String(value || '')
    .replace(/[\u2018\u2019]/g, "'")
    .split(/[:|]|\s+-\s+/)[0]
    .replace(/[.!?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, Math.max(1, maxWords));
  return words.join(' ');
}

const STRUCTURAL_SLUG_RE = /^(open|midroll|partner|close|outro)\b/;
const GENERIC_TOKENS = new Set([
  'disney', 'world', 'walt', 'guide', 'know', 'before', 'after', 'what', 'when',
  'will', 'gets', 'more', 'next', 'this', 'that', 'with', 'from', 'into',
  'about', 'their', 'they', 'have', 'been', 'were', 'your', 'just', 'than',
  'then', 'also', 'only', 'over', 'under', 'near', 'around', 'across',
  'florida', 'buzz', 'park', 'parks', 'resort', 'resorts', 'news', 'update',
  'updates', 'story', 'stories', 'episode', 'today', 'guest', 'guests',
  'explained', 'starts', 'starting', 'beginning', 'including', 'details',
]);
const LOCATION_TOKENS = new Set([
  'epcot', 'magic', 'kingdom', 'animal', 'hollywood', 'studios', 'boardwalk',
  'disney', 'world', 'florida', 'resort', 'park', 'parks',
]);
const GENERIC_SUBJECT_WORDS = new Set([
  ...GENERIC_TOKENS,
  ...LOCATION_TOKENS,
  'character', 'characters', 'holiday', 'breakfast', 'permit', 'permits',
  'construction', 'pavilion', 'meeting', 'meetings', 'grown', 'adult', 'adults',
  'dine', 'dining', 'restaurant', 'lounge', 'hotel', 'room', 'rooms', 'work',
  'site', 'area', 'permit', 'filed', 'files', 'sales', 'daytime', 'expand',
  'close', 'midnight', 'paint', 'blue', 'steel', 'office', 'theater', 'theatre',
  'another', 'change', 'changes', 'specific', 'details', 'improve', 'whether',
  'should', 'remain', 'looking', 'prioritize', 'preserving', 'original',
  'threatens', 'threaten', 'planning', 'choose', 'increases', 'prices',
  'price', 'after', 'these', 'still', 'would', 'could', 'about',
]);
const WEAK_MATCH_WORDS = new Set([
  'period', 'several', 'building', 'buildings', 'covers', 'covered', 'covering',
  'project', 'projects', 'visible', 'being', 'beside', 'continues', 'continue',
  'future', 'pathway', 'advancing', 'appears', 'complex', 'across', 'simple',
  'moment', 'though', 'closure', 'announced', 'shorter', 'hour', 'hours',
  'music', 'live', 'night', 'late', 'beginning', 'started', 'starting',
  'smaller', 'small', 'change', 'changes', 'work', 'works', 'working',
  'comes', 'come', 'down', 'upgrades', 'upgrade', 'larger', 'points', 'point',
  'walking', 'drinks', 'drink', 'attraction', 'attractions', 'quality',
  'repainted', 'repaint', 'tropical', 'americas', 'shape', 'technical',
  'ordinary', 'maintenance', 'price', 'prices',
]);
const TOPIC_SHIFT_RE =
  /\b(?:over at|staying with|and while we are|near magic kingdom|at hollywood studios|one more smaller|okay\.)\b/i;

function normalizeMatchText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function contentTokens(value) {
  return normalizeMatchText(value)
    .split(' ')
    .filter((word) => word.length > 2 && !GENERIC_TOKENS.has(word));
}

function subjectTokens(title) {
  return contentTokens(title).filter(
    (token) => token.length >= 4
      && !GENERIC_SUBJECT_WORDS.has(token)
      && !LOCATION_TOKENS.has(token)
      && !WEAK_MATCH_WORDS.has(token)
  );
}

function titleBigrams(title) {
  const words = normalizeMatchText(title).split(' ').filter(Boolean);
  const grams = [];
  for (let i = 0; i < words.length - 1; i += 1) {
    const left = words[i];
    const right = words[i + 1];
    const leftSubject = left.length >= 4 && !GENERIC_SUBJECT_WORDS.has(left) && !LOCATION_TOKENS.has(left) && !WEAK_MATCH_WORDS.has(left);
    const rightSubject = right.length >= 4 && !GENERIC_SUBJECT_WORDS.has(right) && !LOCATION_TOKENS.has(right) && !WEAK_MATCH_WORDS.has(right);
    if (!leftSubject && !rightSubject) continue;
    if (GENERIC_TOKENS.has(left) || GENERIC_TOKENS.has(right)) continue;
    if (LOCATION_TOKENS.has(left) && LOCATION_TOKENS.has(right)) continue;
    grams.push(`${left} ${right}`);
  }
  return grams;
}

function uniqueTokens(tokens, source, sources, textFor) {
  const mine = new Set(tokens);
  const others = new Set();
  for (const other of sources || []) {
    if (!other || other === source) continue;
    for (const token of subjectTokens(textFor(other))) others.add(token);
  }
  return [...mine].filter((token) => !others.has(token));
}

function titleMatchTokens(source, sources) {
  const tokens = subjectTokens(source?.title || '');
  const unique = new Set(uniqueTokens(tokens, source, sources, (row) => row?.title || ''));
  return tokens.filter((token) => token.length >= 6 || (token.length >= 5 && unique.has(token)) || token.length >= 4);
}

function firstIndexOf(hay, needle) {
  if (!needle) return -1;
  const re = new RegExp(`(?:^|\\s)${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`);
  const match = re.exec(` ${hay} `);
  return match ? Math.max(0, match.index - 1) : -1;
}

function characterMeetDiscussed(text, title) {
  const hay = normalizeMatchText(text);
  const titled = normalizeMatchText(title);
  if (!/\bmeet/.test(titled) || !/\bcharacter/.test(titled)) return null;
  const phrases = ['meeting disney characters', 'character meet', 'meet and greet', 'character greeting', 'grown up guide'];
  for (const phrase of phrases) {
    const index = firstIndexOf(hay, phrase);
    if (index >= 0) return { discussed: true, index, evidence: phrase };
  }
  return { discussed: false, index: -1, evidence: '' };
}

function sourceDiscussedIn(text, source, sources = []) {
  const hay = normalizeMatchText(text);
  if (!hay || !source?.title) return { discussed: false, index: -1, evidence: '' };

  const meet = characterMeetDiscussed(text, `${source.title} ${source.summary || ''}`);
  if (meet) return meet;

  const hits = [];
  for (const gram of titleBigrams(source.title)) {
    const index = firstIndexOf(hay, gram);
    if (index >= 0) hits.push({ index, evidence: gram });
  }

  const titleTokens = subjectTokens(source.title);
  const shortTitleHits = titleTokens.filter((token) => token.length === 4 && firstIndexOf(hay, token) >= 0);
  for (const token of titleMatchTokens(source, sources)) {
    if (token.length === 4 && shortTitleHits.length < 2) continue;
    const index = firstIndexOf(hay, token);
    if (index >= 0) hits.push({ index, evidence: token });
  }

  // Summaries can name the spoken subject when the headline does not
  // (holiday souvenirs discussed as popcorn buckets and sippers). A summary
  // word counts only when it is unique to this source and specific.
  const summaryTokens = uniqueTokens(
    subjectTokens(source.summary || '').filter((token) => token.length >= 6),
    source,
    sources,
    (row) => `${row?.title || ''} ${row?.summary || ''}`
  );
  const summaryHits = [];
  for (const token of summaryTokens) {
    const index = firstIndexOf(hay, token);
    if (index >= 0) summaryHits.push({ index, evidence: token });
  }
  // One summary word is too easy to collide with. Require two spoken summary words
  // unless the title already matched this passage.
  if (hits.length || summaryHits.length >= 2) hits.push(...summaryHits);

  if (hits.length) {
    hits.sort((a, b) => a.index - b.index);
    const evidence = new Set(hits.map((hit) => hit.evidence));
    const bigramHit = hits.some((hit) => hit.evidence.includes(' '));
    const titleTokenCount = subjectTokens(source.title).length;
    // One incidental word is not enough when the source names a fuller subject.
    if (!bigramHit && evidence.size < 2 && titleTokenCount > 1) {
      return { discussed: false, index: -1, evidence: '' };
    }
    return { discussed: true, index: hits[0].index, evidence: hits[0].evidence };
  }
  return { discussed: false, index: -1, evidence: '' };
}

function discussedSourcesIn(text, sources = []) {
  const included = (sources || []).filter((source) => source && source.title && source.included !== false);
  const matched = included
    .map((source) => ({ source, ...sourceDiscussedIn(text, source, included) }))
    .filter((row) => row.discussed)
    .sort((a, b) => a.index - b.index || String(a.source.title).localeCompare(String(b.source.title)));

  const kept = [];
  for (const row of matched) {
    const tokens = new Set(subjectTokens(row.source.title));
    const duplicate = kept.find((prior) => {
      const priorTokens = subjectTokens(prior.source.title);
      return priorTokens.some((token) => tokens.has(token));
    });
    if (duplicate && /\?$/.test(String(row.source.title || '').trim())) continue;
    if (duplicate && subjectTokens(row.source.title).length <= subjectTokens(duplicate.source.title).length) continue;
    kept.push(row);
  }
  return kept;
}

function splitSubjectPassages(segmentText, subjects) {
  const speech = plainSpeech(segmentText);
  const hay = normalizeMatchText(speech);
  if (!subjects.length) {
    return [{ subject: null, passage: speech, start: 0 }];
  }
  const cuts = subjects.map((subject, index) => ({
    subject,
    start: Math.max(0, Number(subject.index) || 0),
    index,
  }));
  cuts.sort((a, b) => a.start - b.start);
  cuts[0].start = 0;
  return cuts.map((cut, index) => {
    const end = index + 1 < cuts.length ? cuts[index + 1].start : hay.length;
    const passage = speechFromNormalizedRange(speech, hay, cut.start, end);
    return { subject: cut.subject, passage: passage || speech, start: cut.start };
  });
}

function speechFromNormalizedRange(speech, hay, start, end) {
  const before = hay.slice(0, start).split(' ').filter(Boolean).length;
  const count = hay.slice(start, end).split(' ').filter(Boolean).length;
  const words = String(speech || '').split(/\s+/).filter(Boolean);
  return words.slice(before, before + Math.max(1, count)).join(' ');
}

function headlineFromPassage(passage, fallback) {
  return storyHeadline(passage, '') || clipHeadline(passage, 6) || fallback;
}

function labelFromPassage(passage, sourceTitle = '') {
  const spoken = headlineFromPassage(passage, '') || clipHeadline(passage, 6);
  if (spoken) return spoken;
  return clipHeadline(sourceTitle, 6) || 'Disney World Update';
}

function promptForSubject(label, passage) {
  const { passageSceneDirection } = require('./videoVisuals');
  const spoken = String(passage || '').replace(/\s+/g, ' ').trim().slice(0, 280);
  const scene = passageSceneDirection({ passage: spoken, label: '' })
    || passageSceneDirection({ passage: spoken, label })
    || String(label || 'the story subject').trim();
  const lighting = /\b(night|nighttime|evening|after dark|twilight|later hours)\b/i.test(spoken)
    ? 'Evening or nighttime light that matches the narration'
    : 'Natural daylight';
  return (
    `Original photorealistic editorial travel photograph of ${scene}. `
    + `Narration: ${spoken || label}. `
    + `${lighting}, neutral white balance, no yellow wash. `
    + 'No crowds of identifiable guests. No costumes, characters, or performers as the central subject. '
    + 'No text or logos'
  );
}

function subjectsForSegment(segment, sources) {
  const text = plainSpeech(segment.text);
  const matched = discussedSourcesIn(text, sources);
  if (matched.length) {
    return matched.map((row) => ({
      label: labelFromPassage(text, row.source.title)
        || clipHeadline(row.source.title, 6)
        || sourceStoryTitle(row.source, headlineFromPassage(text, 'Disney World Update')),
      title: row.source.title,
      source: row.source,
      index: row.index,
      passageHint: row.evidence,
    }));
  }

  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  const shifted = [];
  let bucket = [];
  const flush = () => {
    if (!bucket.length) return;
    const passage = bucket.join(' ');
    shifted.push({
      label: headlineFromPassage(passage, `Disney World Update`),
      title: headlineFromPassage(passage, 'Disney World Update'),
      source: null,
      index: normalizeMatchText(text).indexOf(normalizeMatchText(bucket[0]).slice(0, 24)),
      passageHint: passage.slice(0, 80),
    });
    bucket = [];
  };
  for (const sentence of sentences) {
    if (bucket.length && TOPIC_SHIFT_RE.test(sentence)) flush();
    bucket.push(sentence);
  }
  flush();
  if (shifted.length > 1) return shifted;
  return [{
    label: headlineFromPassage(text, 'Disney World Update'),
    title: headlineFromPassage(text, 'Disney World Update'),
    source: null,
    index: 0,
    passageHint: text.slice(0, 80),
  }];
}

function imagesForSubjectCount(subjectCount, imagesPerTopic) {
  const preferred = Math.max(1, Math.min(2, Number(imagesPerTopic) || 2));
  return subjectCount > 1 ? 1 : preferred;
}

/**
 * Build the stills plan exclusively from marked script segments.
 * Sources can name a discussed subject. They cannot add a still.
 */
function planStillsFromScript({
  scriptText,
  sources = [],
  imagesPerTopic = 2,
} = {}) {
  const segments = parseMarkedSegments(scriptText);
  const includedSources = (sources || []).filter((source) => source && source.title && source.included !== false);
  const topics = [];
  const stills = [];
  const plannedSources = new Set();

  for (const segment of segments) {
    if (STRUCTURAL_SLUG_RE.test(segment.slug) || segment.slug === 'open') continue;
    const discovered = subjectsForSegment(segment, includedSources);
    const freshSubjects = discovered.filter((subject) => {
      const key = subject.source?.title || '';
      if (!key) return true;
      if (plannedSources.has(key)) return false;
      plannedSources.add(key);
      return true;
    });
    // A later recap of an earlier story should not add another still.
    // If the whole segment is that returning subject, keep it.
    const subjects = freshSubjects.length ? freshSubjects : discovered;
    if (!subjects.length) continue;
    const passages = splitSubjectPassages(segment.text, subjects);
    const perSubject = imagesForSubjectCount(subjects.length, imagesPerTopic);
    let imageIndex = 0;
    const topicPrompts = [];
    passages.forEach((entry, subjectIndex) => {
      const subject = subjects[subjectIndex] || subjects[0];
      const passage = entry.passage || plainSpeech(segment.text);
      const label = labelFromPassage(passage, subject.title || subject.label) || subject.label;
      for (let copy = 0; copy < perSubject; copy += 1) {
        const prompt = promptForSubject(label, passage);
        topicPrompts.push(prompt);
        stills.push({
          segmentSlug: segment.slug,
          imageIndex,
          subject: label,
          label,
          sourceTitle: subject.title || '',
          sourceUrl: subject.source?.url || '',
          passage,
          prompt,
          category: 'disney-world-news',
        });
        imageIndex += 1;
      }
    });
    topics.push({
      slug: segment.slug,
      title: subjects[0]?.label || headlineFromPassage(segment.text, `Disney World Update`),
      description: '',
      category: 'disney-world-news',
      prompts: topicPrompts,
      subjects: subjects.map((subject) => subject.label),
    });
  }

  return {
    topics,
    stills,
    discussedSourceTitles: [...new Set(stills.map((still) => still.sourceTitle).filter(Boolean))],
  };
}

function normalizeSubject(value) {
  return normalizeMatchText(value);
}

function subjectEvidence(value) {
  return `${value?.source_title || value?.sourceTitle || ''} ${value?.subject || ''} ${value?.label || ''}`;
}

function subjectsCompatible(previous, scene) {
  const previousSubject = normalizeSubject(previous?.subject || previous?.label);
  const nextSubject = normalizeSubject(scene?.subject || scene?.label);
  if (previousSubject && nextSubject && previousSubject === nextSubject) return true;
  const previousSource = normalizeSubject(previous?.source_title || previous?.sourceTitle);
  const nextSource = normalizeSubject(scene?.sourceTitle || scene?.source_title);
  if (previousSource && nextSource && previousSource === nextSource) return true;
  const previousTokens = subjectTokens(subjectEvidence(previous));
  const nextTokens = new Set(subjectTokens(subjectEvidence(scene)));
  if (!previousTokens.length || !nextTokens.size) return false;
  return previousTokens.some((token) => token.length >= 5 && nextTokens.has(token));
}

function stillMatchesPlan(previous, scene) {
  if (!previous || !scene) return false;
  const sameSlot = String(previous.segment_slug || previous.segmentSlug || '') === String(scene.segmentSlug || '')
    && Number(previous.image_index ?? previous.imageIndex) === Number(scene.imageIndex);
  const previousSubject = normalizeSubject(previous.subject || previous.label);
  const nextSubject = normalizeSubject(scene.subject || scene.label);
  if (!previousSubject || !nextSubject) return sameSlot;
  return sameSlot && subjectsCompatible(previous, scene);
}

function reconcileStillsBoardItems(existingItems, plannedStills) {
  const prior = Array.isArray(existingItems) ? existingItems : [];
  const planned = Array.isArray(plannedStills) ? plannedStills : [];
  const kept = [];
  const used = new Set();

  for (const scene of planned) {
    const candidates = prior
      .map((item, index) => ({ item, index }))
      .filter(({ item, index }) => !used.has(index) && subjectsCompatible(item, scene));
    candidates.sort((a, b) => {
      const aIndex = Number(a.item.image_index ?? a.item.imageIndex) === Number(scene.imageIndex) ? 0 : 1;
      const bIndex = Number(b.item.image_index ?? b.item.imageIndex) === Number(scene.imageIndex) ? 0 : 1;
      if (aIndex !== bIndex) return aIndex - bIndex;
      const aSeg = String(a.item.segment_slug || '') === String(scene.segmentSlug) ? 0 : 1;
      const bSeg = String(b.item.segment_slug || '') === String(scene.segmentSlug) ? 0 : 1;
      return aSeg - bSeg;
    });
    const match = candidates[0]?.item;
    if (match) {
      used.add(candidates[0].index);
      kept.push({
        ...match,
        id: `${scene.segmentSlug}-${Number(scene.imageIndex) || 0}`,
        segment_slug: scene.segmentSlug,
        image_index: Number(scene.imageIndex) || 0,
        label: scene.label,
        subject: scene.subject || scene.label,
        source_title: scene.sourceTitle || match.source_title || '',
        caption: scene.passage || scene.caption || match.caption || '',
        passage: scene.passage || match.passage || '',
        prompt: scene.prompt || match.prompt || '',
      });
    } else {
      kept.push({
        id: `${scene.segmentSlug}-${Number(scene.imageIndex) || 0}`,
        segment_slug: scene.segmentSlug,
        image_index: Number(scene.imageIndex) || 0,
        label: scene.label,
        subject: scene.subject || scene.label,
        caption: scene.passage || '',
        passage: scene.passage || '',
        prompt: scene.prompt || '',
        category: scene.category || 'disney-world-news',
        public_url: null,
        storage_path: null,
        source: null,
        status: 'pending',
        rejection_note: '',
        error: null,
      });
    }
  }

  const removed = prior.filter((item, index) => !used.has(index));
  return { items: kept, removed };
}

function excludedSources(scriptText, sources = []) {
  const speech = plainSpeech(
    parseMarkedSegments(scriptText)
      .filter((segment) => !STRUCTURAL_SLUG_RE.test(segment.slug))
      .map((segment) => segment.text)
      .join(' ')
  );
  return (sources || [])
    .filter((source) => source && source.title && source.included !== false)
    .filter((source) => !sourceDiscussedIn(speech, source, sources).discussed);
}

module.exports = {
  STRUCTURAL_SLUG_RE,
  discussedSourcesIn,
  excludedSources,
  normalizeMatchText,
  planStillsFromScript,
  reconcileStillsBoardItems,
  sourceDiscussedIn,
  stillMatchesPlan,
};
