'use strict';

/**
 * Plan YouTube stills from the finalized podcast script.
 * Research articles and candidate sources may label a subject only after
 * that subject is actually discussed in the narration.
 */

const crypto = require('crypto');
const { parseMarkedSegments, plainSpeech } = require('./videoPlan');
const { splitSpeech, wordsOf, endsSentence } = require('./speechSplit');
const { articleTextOf } = require('./stillArticles');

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
  'confirmed', 'versus', 'brought', 'arrive', 'arrives', 'returns', 'return',
  'debut', 'report', 'reports', 'reported', 'require', 'requires', 'major',
]);
const isNumber = (word) => /^\d+$/.test(word);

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
      && !isNumber(token)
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
    if (isNumber(left) || isNumber(right)) continue;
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
    .filter((w) => w.length > 2 && !isNumber(w) && !RANK_STOP.has(w))
    .map((w) => w.replace(/([^s])s$/, '$1'));
}

function phrasesOf(value) {
  const words = normalizeMatchText(value).split(' ').filter(Boolean);
  const out = [];
  for (let i = 0; i < words.length - 1; i += 1) {
    const [l, r] = [words[i], words[i + 1]];
    // A year or price in common does not mean two texts are about the same thing.
    if (isNumber(l) || isNumber(r)) continue;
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

const PLACE_TOKENS = new Set([...LOCATION_TOKENS, 'springs', 'orlando']);

/** True when a phrase is more than a park name or filler words. */
function namesSomething(phrase) {
  return phrase.split(' ').some((w) => !PLACE_TOKENS.has(w) && !RANK_STOP.has(w));
}

/** Title words that set an article apart from another one, and how many the host says. */
function namesOwnStory(text, source, leadWords) {
  const hay = normalizeMatchText(text);
  const padded = ` ${hay} `;
  const own = [...new Set(subjectTokens(source.title))]
    .filter((t) => !PLACE_TOKENS.has(t) && !leadWords.has(t.replace(/([^s])s$/, '$1')));
  const spoken = own.filter((t) => firstIndexOf(hay, t) >= 0);
  if (!spoken.length) return [];
  const enough = spoken.length >= Math.min(2, own.length) || spoken.some((t) => countOf(padded, t) >= 2);
  return enough || phrasesOf(source.title).some((p) => countOf(padded, p) > 0) ? spoken : [];
}

/**
 * Pick the sources a segment is actually about. The strongest article leads.
 * Another source is kept only when it is a distinct story discussed in its own part.
 * `distinct` holds every separate story in the segment, for labelling each still.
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
    const said = phrasesOf(source.title).map((p) => ({ phrase: p, times: countOf(hay, p) })).filter((p) => p.times > 0);
    // Names built from everyday words, such as "After Hours", count when the host keeps saying them.
    const named = said.some((p) => p.times >= 2 && namesSomething(p.phrase));
    if (!row && said.length < 2 && !named) continue;
    const anchor = sourceAnchor(text, source);
    const index = anchor >= 0 ? anchor : row?.index ?? -1;
    if (index < 0) continue;
    matched.push({ source, index, score: sourceScore(text, source, included), wordIndex: wordIndexAt(text, index) });
  }
  if (!matched.length) return { subjects: [{ source: null, title: '', wordIndex: 0 }], distinct: [] };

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
    if (isSecondarySource(row.source) || taken.has(row.source.title) || row.elsewhere) continue;
    if (row.score < lead.score * 0.45) continue;
    const ownHits = namesOwnStory(text, row.source, leadWords);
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
  const inOrder = (rows) => rows.slice().sort((a, b) => a.wordIndex - b.wordIndex)
    .map((row) => ({ source: row.source, title: row.source.title, wordIndex: row.wordIndex }));
  return { subjects: inOrder(chosen.slice(0, 2)), distinct: inOrder(chosen) };
}

/**
 * The story one still's passage spends the most words on. A segment can hold more
 * stories than stills, so the segment's strongest article may belong to another still.
 */
function subjectOfPassage(passage, distinct, sources) {
  const spent = new Map(distinct.map((row) => [row, 0]));
  let current = null;
  let waiting = 0;
  for (const sentence of String(passage).split(/(?<=[.!?][”’"')]*)\s+/)) {
    const length = wordsOf(sentence).length;
    let best = null;
    let bestScore = 0;
    for (const row of distinct) {
      if (!namesOwnStory(sentence, row.source, new Set()).length && !phrasesOf(row.source.summary || '').some((p) => countOf(` ${normalizeMatchText(sentence)} `, p) > 0)) continue;
      const score = sourceScore(sentence, row.source, sources);
      if (score > bestScore) { best = row; bestScore = score; }
    }
    current = best || current;
    if (current) { spent.set(current, spent.get(current) + length + waiting); waiting = 0; } else waiting += length;
  }
  return [...spent.entries()].reduce((top, entry) => (entry[1] > (top ? top[1] : 0) ? entry : top), null)?.[0] || null;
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
  const { fallbackHeadline, fallbackShots, shotPrompt, shotsForStill } = require('./stillBriefs');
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
    const found = subjectsForSegment(segment, includedSources, plannedSources, owner);
    const lead = found.subjects.slice(0, perTopic);
    const preferred = lead.length > 1 && lead.length === perTopic
      ? lead.slice(1).map((subject) => subject.wordIndex)
      : [];
    const portions = splitSpeech(speech, perTopic, preferred).filter(Boolean);
    const spread = (i) => lead[Math.min(lead.length - 1, Math.floor((i * lead.length) / portions.length))];
    // Each still is named after the story its own passage covers.
    const subjects = [];
    const subjectIndexes = portions.map((passage, i) => {
      const subject = (found.distinct.length > 1 && subjectOfPassage(passage, found.distinct, includedSources)) || spread(i);
      const known = subjects.findIndex((row) => row.title === subject.title);
      return known >= 0 ? known : subjects.push(subject) - 1;
    });
    subjects.forEach((subject) => subject.source && plannedSources.add(subject.title));
    const storyKey = storyKeyFor(speech);
    const topicSources = subjects.filter((subject) => subject.source).map((subject) => ({
      title: subject.source.title,
      summary: String(subject.source.summary || '').slice(0, 500),
    }));
    const headline = fallbackHeadline({ story: speech, sources: topicSources });
    const topicPrompts = [];
    const shotCache = new Map();
    const subjectAt = (i) => subjectIndexes[i];
    portions.forEach((passage, imageIndex) => {
      const subjectIndex = subjectAt(imageIndex);
      const subject = subjects[subjectIndex];
      const subjectSources = subject.source
        ? [{
          title: subject.source.title,
          summary: String(subject.source.summary || '').slice(0, 500),
          ...(articleTextOf(subject.source) ? { article: articleTextOf(subject.source) } : {}),
        }]
        : [];
      const story = subjects.length > 1 ? portions.filter((_, i) => subjectAt(i) === subjectIndex).join(' ') : speech;
      const label = subjects.length > 1 ? fallbackHeadline({ story, sources: subjectSources }) : headline;
      if (!shotCache.has(story)) {
        shotCache.set(story, fallbackShots({
          story,
          sources: subjectSources,
          headline: label,
          passages: portions.filter((_, i) => subjectAt(i) === subjectIndex),
        }));
      }
      const shotIndex = subjects.length > 1 ? portions.slice(0, imageIndex).filter((_, i) => subjectAt(i) === subjectIndex).length : imageIndex;
      const shot = shotsForStill({ shots: shotCache.get(story) }, shotIndex)[0];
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
        storyImageUrl: subject.source?.image_url || '',
        passage,
        story,
        storyKey,
        briefKey: subjects.length > 1 ? `${storyKey}:${subjectIndex}` : storyKey,
        shotIndex,
        briefPassages: portions.filter((_, i) => subjectAt(i) === subjectIndex),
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
      // A brief written for another article would keep that article's title on this still.
      const briefedFrom = match.source_title || match.visual_brief?.source_title;
      const renamed = Boolean(briefedFrom && scene.sourceTitle && normalizeSubject(briefedFrom) !== normalizeSubject(scene.sourceTitle));
      const storyPart = (key) => String(key || '').split(':')[0];
      const brief = match.visual_brief && !renamed && (!briefKey || storyPart(match.visual_brief.story_key) === storyPart(briefKey))
        ? { ...match.visual_brief, story_key: briefKey || match.visual_brief.story_key }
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
