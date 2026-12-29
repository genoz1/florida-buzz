'use strict';

/**
 * Plan YouTube stills from the finalized podcast script.
 * Research articles and candidate sources may label a subject only after
 * that subject is actually discussed in the narration.
 */

const crypto = require('crypto');
const { parseMarkedSegments, plainSpeech } = require('./videoPlan');
const { splitSpeech, wordsOf, endsSentence } = require('./speechSplit');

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

/** Map a character offset in normalizeMatchText(speech) back to a speech word index. */
function wordIndexAt(speech, normalizedIndex) {
  const words = wordsOf(speech);
  let offset = 0;
  for (let i = 0; i < words.length; i += 1) {
    const token = normalizeMatchText(words[i]);
    if (!token) continue;
    if (normalizedIndex < offset + token.length + 1) return i;
    offset += token.length + 1;
  }
  return Math.max(0, words.length - 1);
}

function sentenceStartBefore(words, index) {
  let i = Math.min(index, words.length - 1);
  while (i > 0 && !endsSentence(words[i - 1])) i -= 1;
  return Math.max(0, i);
}

function isSecondarySource(source) {
  const kind = String(source?.source_kind || '').toLowerCase();
  if (kind === 'buzz_board' || kind === 'evergreen_topic') return true;
  return !kind && /\?\s*$/.test(String(source?.title || ''));
}

const RANK_STOP = new Set((
  'the and for with from that this into over about their they have been were your will what when more next '
  + 'disney world walt florida buzz park parks resort resorts news update guide guests guest fans new now '
  + 'are was has had its you how can all one two also just than then after before while some most'
).split(' '));

function rankWords(value) {
  return normalizeMatchText(value).split(' ')
    .filter((w) => w.length > 2 && !RANK_STOP.has(w))
    .map((w) => w.replace(/([^s])s$/, '$1'));
}

function phrasesOf(value) {
  const words = normalizeMatchText(value).split(' ').filter(Boolean);
  const out = [];
  for (let i = 0; i < words.length - 1; i += 1) {
    const [l, r] = [words[i], words[i + 1]];
    if (l.length < 3 || r.length < 3 || RANK_STOP.has(l) && RANK_STOP.has(r)) continue;
    if (/^(the|and|for|with|from|that|this|into|are|was|has|its|you|can)$/.test(l) || /^(the|and|for|with|from|that|this|into|are|was|has|its|you|can)$/.test(r)) continue;
    if (LOCATION_TOKENS.has(l) && LOCATION_TOKENS.has(r)) continue;
    out.push(`${l} ${r}`);
  }
  return [...new Set(out)];
}

function countOf(hay, needle) {
  let n = 0;
  let at = hay.indexOf(` ${needle} `);
  while (at >= 0) { n += 1; at = hay.indexOf(` ${needle} `, at + 1); }
  return n;
}

const wordCountCache = new WeakMap();
function sourceWordCounts(sources) {
  if (wordCountCache.has(sources)) return wordCountCache.get(sources);
  const counts = new Map();
  for (const source of sources) {
    for (const w of new Set(rankWords(`${source.title} ${source.summary || ''}`))) counts.set(w, (counts.get(w) || 0) + 1);
  }
  wordCountCache.set(sources, counts);
  return counts;
}

/** How strongly a segment is about a source, using repeated title phrases and summary overlap. */
function sourceScore(text, source, sources = []) {
  const hay = ` ${normalizeMatchText(text)} `;
  const freq = new Map();
  for (const w of rankWords(text)) freq.set(w, (freq.get(w) || 0) + 1);
  const counts = sourceWordCounts(sources);
  const docFreq = (w) => counts.get(w) || 1;
  const weigh = (words, factor) => [...new Set(words)].reduce((sum, w) => {
    const n = freq.get(w) || 0;
    if (!n) return sum;
    const loc = LOCATION_TOKENS.has(w) ? 0.4 : 1;
    return sum + factor * loc * (1 + Math.log(n)) / Math.sqrt(docFreq(w));
  }, 0);
  const phrases = phrasesOf(`${source.title}. ${source.summary || ''}`);
  const phraseScore = phrases.reduce((sum, p) => sum + Math.min(4, countOf(hay, p)) * 1.5, 0);
  return weigh(rankWords(source.title), 2) + weigh(rankWords(source.summary || ''), 1) + phraseScore;
}

function sourceAnchor(text, source) {
  const hay = normalizeMatchText(text);
  const hits = [...phrasesOf(source.title), ...subjectTokens(source.title)]
    .map((p) => firstIndexOf(hay, p)).filter((i) => i >= 0);
  if (hits.length) return Math.min(...hits);
  const summaryHits = phrasesOf(source.summary || '').map((p) => firstIndexOf(hay, p)).filter((i) => i >= 0);
  return summaryHits.length ? Math.min(...summaryHits) : -1;
}

/**
 * Pick the sources a segment is actually about. The strongest article leads.
 * A second source is kept only when it is a distinct story discussed in its own part.
 */
function subjectsForSegment(segment, sources, taken = new Set(), owner = null) {
  const text = plainSpeech(segment.text);
  const words = wordsOf(text);
  const included = (sources || []).filter((source) => source && source.title && source.included !== false);
  const hay = ` ${normalizeMatchText(text)} `;
  const matched = [];
  for (const source of included) {
    const found = sourceDiscussedIn(text, source, included);
    const row = found.discussed ? found : null;
    const phraseHits = phrasesOf(source.title).filter((p) => countOf(hay, p) > 0).length;
    if (!row && phraseHits < 2) continue;
    const anchor = sourceAnchor(text, source);
    const index = anchor >= 0 ? anchor : row?.index ?? -1;
    if (index < 0) continue;
    matched.push({ source, index, score: sourceScore(text, source, included), wordIndex: wordIndexAt(text, index) });
  }
  if (!matched.length) return [{ source: null, title: '', wordIndex: 0 }];

  const primaryPool = matched.filter((row) => !isSecondarySource(row.source));
  const pool = (primaryPool.length ? primaryPool : matched)
    .map((row) => {
      const elsewhere = owner && owner.get(row.source) && owner.get(row.source) !== segment.slug;
      return { ...row, elsewhere, rank: row.score * (taken.has(row.source.title) || elsewhere ? 0.4 : 1) };
    })
    .sort((a, b) => b.rank - a.rank || a.index - b.index);
  const lead = pool[0];
  const chosen = [lead];
  const leadWords = new Set(rankWords(`${lead.source.title} ${lead.source.summary || ''}`));
  for (const row of pool.slice(1)) {
    if (chosen.length >= 2) break;
    if (isSecondarySource(row.source) || taken.has(row.source.title) || row.elsewhere) continue;
    if (row.score < lead.score * 0.45) continue;
    const own = [...new Set(subjectTokens(row.source.title))].filter((t) => !leadWords.has(t.replace(/([^s])s$/, '$1')));
    const ownHits = own.filter((t) => firstIndexOf(normalizeMatchText(text), t) >= 0);
    if (!ownHits.length) continue;
    const first = Math.min(...ownHits.map((t) => wordIndexAt(text, firstIndexOf(normalizeMatchText(text), t))));
    const start = sentenceStartBefore(words, first);
    const leadStart = sentenceStartBefore(words, lead.wordIndex);
    if (start === leadStart) continue;
    // The second source must dominate its own stretch of the segment.
    const cut = Math.max(start, leadStart);
    const [left, right] = [words.slice(0, cut).join(' '), words.slice(cut).join(' ')];
    const mine = start > leadStart ? right : left;
    const theirs = start > leadStart ? left : right;
    if (sourceScore(mine, row.source, included) < sourceScore(mine, lead.source, included)) continue;
    if (sourceScore(theirs, lead.source, included) < sourceScore(theirs, row.source, included)) continue;
    chosen.push({ ...row, wordIndex: start });
  }
  chosen.sort((a, b) => a.wordIndex - b.wordIndex);
  return chosen.map((row) => ({ source: row.source, title: row.source.title, wordIndex: row.wordIndex }));
}

/** The segment where each source fits best, so one article does not label two stories. */
function sourceOwners(segments, sources) {
  const owner = new Map();
  const stories = segments
    .filter((segment) => !STRUCTURAL_SLUG_RE.test(segment.slug))
    .map((segment) => ({ slug: segment.slug, text: plainSpeech(segment.text) }));
  if (stories.length < 2) return owner;
  for (const source of sources) {
    let best = 0;
    for (const story of stories) {
      const score = sourceScore(story.text, source, sources);
      if (score > best) { best = score; owner.set(source, story.slug); }
    }
  }
  return owner;
}

function storyKeyFor(text) {
  return crypto.createHash('sha256').update(normalizeMatchText(text)).digest('hex').slice(0, 16);
}

/**
 * Build the stills plan exclusively from marked script segments.
 * Each still owns one contiguous, sentence-aligned portion of its segment.
 */
function planStillsFromScript({
  scriptText,
  sources = [],
  imagesPerTopic = 2,
} = {}) {
  const { fallbackHeadline, fallbackShots, shotPrompt } = require('./stillBriefs');
  const segments = parseMarkedSegments(scriptText);
  const includedSources = (sources || []).filter((source) => source && source.title && source.included !== false);
  const perTopic = Math.max(1, Math.min(3, Number(imagesPerTopic) || 2));
  const topics = [];
  const stills = [];
  const plannedSources = new Set();
  const owner = sourceOwners(segments, includedSources);

  for (const segment of segments) {
    if (STRUCTURAL_SLUG_RE.test(segment.slug) || segment.slug === 'open') continue;
    const speech = plainSpeech(segment.text);
    if (!speech) continue;
    const subjects = subjectsForSegment(segment, includedSources, plannedSources, owner).slice(0, perTopic);
    subjects.forEach((subject) => subject.source && plannedSources.add(subject.title));

    const preferred = subjects.length > 1 && subjects.length === perTopic
      ? subjects.slice(1).map((subject) => subject.wordIndex)
      : [];
    const portions = splitSpeech(speech, perTopic, preferred).filter(Boolean);
    const storyKey = storyKeyFor(speech);
    const topicSources = subjects.filter((subject) => subject.source).map((subject) => ({
      title: subject.source.title,
      summary: String(subject.source.summary || '').slice(0, 500),
    }));
    const headline = fallbackHeadline({ story: speech, sources: topicSources });
    const topicPrompts = [];
    const shotCache = new Map();
    const subjectAt = (i) => Math.min(subjects.length - 1, Math.floor((i * subjects.length) / portions.length));
    portions.forEach((passage, imageIndex) => {
      const subjectIndex = subjectAt(imageIndex);
      const subject = subjects[subjectIndex];
      const subjectSources = subject.source
        ? [{ title: subject.source.title, summary: String(subject.source.summary || '').slice(0, 500) }]
        : [];
      const story = subjects.length > 1 ? portions.filter((_, i) => subjectAt(i) === subjectIndex).join(' ') : speech;
      const label = subjects.length > 1 ? fallbackHeadline({ story, sources: subjectSources }) : headline;
      if (!shotCache.has(story)) shotCache.set(story, fallbackShots({ story, sources: subjectSources, headline: label }));
      const shots = shotCache.get(story);
      const shotIndex = subjects.length > 1 ? portions.slice(0, imageIndex).filter((_, i) => subjectAt(i) === subjectIndex).length : imageIndex;
      const shot = shots[shotIndex % shots.length];
      const prompt = shotPrompt(shot);
      topicPrompts.push(prompt);
      stills.push({
        segmentSlug: segment.slug,
        imageIndex,
        subject: label,
        label,
        planLabel: label,
        sourceTitle: subject.title || '',
        sourceUrl: subject.source?.url || '',
        passage,
        story,
        storyKey,
        briefKey: subjects.length > 1 ? `${storyKey}:${subjectIndex}` : storyKey,
        shotIndex,
        storySources: subjectSources,
        prompt,
        category: 'disney-world-news',
      });
    });
    topics.push({
      slug: segment.slug,
      title: headline,
      description: '',
      category: 'disney-world-news',
      prompts: topicPrompts,
      subjects: subjects.map((subject) => subject.title || headline),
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
  return `${value?.source_title || value?.sourceTitle || ''} ${value?.plan_label || value?.planLabel || ''} ${value?.subject || ''} ${value?.label || ''}`;
}

function passageOverlap(a, b) {
  const left = new Set(contentTokens(a));
  const right = new Set(contentTokens(b));
  if (left.size < 4 || right.size < 4) return 0;
  let hit = 0;
  for (const token of left) if (right.has(token)) hit += 1;
  return hit / Math.min(left.size, right.size);
}

function subjectsCompatible(previous, scene) {
  const previousKey = previous?.story_key || previous?.storyKey;
  const nextKey = scene?.storyKey || scene?.story_key;
  if (previousKey && nextKey && previousKey === nextKey) return true;
  const previousSubject = normalizeSubject(previous?.plan_label || previous?.subject || previous?.label);
  const nextSubject = normalizeSubject(scene?.planLabel || scene?.subject || scene?.label);
  if (previousSubject && nextSubject && previousSubject === nextSubject) return true;
  const previousSource = normalizeSubject(previous?.source_title || previous?.sourceTitle);
  const nextSource = normalizeSubject(scene?.sourceTitle || scene?.source_title);
  if (previousSource && nextSource && previousSource === nextSource) return true;
  const previousPassage = previous?.passage || previous?.caption || '';
  const nextPassage = scene?.story || scene?.passage || scene?.caption || '';
  if (previousPassage && nextPassage && passageOverlap(previousPassage, nextPassage) >= 0.6) return true;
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
      const aSeg = String(a.item.segment_slug || '') === String(scene.segmentSlug) ? 0 : 1;
      const bSeg = String(b.item.segment_slug || '') === String(scene.segmentSlug) ? 0 : 1;
      if (aSeg !== bSeg) return aSeg - bSeg;
      const aIndex = Number(a.item.image_index ?? a.item.imageIndex) === Number(scene.imageIndex) ? 0 : 1;
      const bIndex = Number(b.item.image_index ?? b.item.imageIndex) === Number(scene.imageIndex) ? 0 : 1;
      return aIndex - bIndex;
    });
    const match = candidates[0]?.item;
    const planLabel = scene.planLabel || scene.label;
    if (match) {
      used.add(candidates[0].index);
      const briefKey = scene.briefKey || scene.storyKey;
      const brief = match.visual_brief && (!briefKey || match.visual_brief.story_key === briefKey)
        ? match.visual_brief
        : null;
      kept.push({
        ...match,
        id: `${scene.segmentSlug}-${Number(scene.imageIndex) || 0}`,
        segment_slug: scene.segmentSlug,
        image_index: Number(scene.imageIndex) || 0,
        label: brief ? match.label || scene.label : scene.label,
        subject: brief ? match.subject || scene.subject : scene.subject || scene.label,
        plan_label: planLabel,
        story_key: scene.storyKey || match.story_key || '',
        source_title: scene.sourceTitle || match.source_title || '',
        caption: scene.passage || scene.caption || match.caption || '',
        passage: scene.passage || match.passage || '',
        prompt: brief || match.public_url ? match.prompt || scene.prompt : scene.prompt || match.prompt || '',
        visual_brief: brief,
      });
    } else {
      kept.push({
        id: `${scene.segmentSlug}-${Number(scene.imageIndex) || 0}`,
        segment_slug: scene.segmentSlug,
        image_index: Number(scene.imageIndex) || 0,
        label: scene.label,
        subject: scene.subject || scene.label,
        plan_label: planLabel,
        story_key: scene.storyKey || '',
        source_title: scene.sourceTitle || '',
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
