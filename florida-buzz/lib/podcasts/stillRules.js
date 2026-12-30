'use strict';

/**
 * Rules shared by choosing, drawing and reviewing podcast stills:
 * layouts that repeat, wording that contradicts the reviewer, eras the article
 * never mentions, and places that must look closed.
 */

const { GENERIC_WORDS, tokens } = require('./stillSubjects');

const LAYOUTS = [
  ['phone', /\b(?:smart)?phones?\b|\btablet\b|\bapp screen\b/i],
  ['display case', /\b(?:glass|display|museum|archival)(?:[- ]\w+){0,2}[- ]cases?\b|\bunder (?:\w+ )?glass\b|\bvitrines?\b/i],
  ['stage', /\b(?:stage|podium|choir|orchestra)\b/i],
  ['framed wall', /\b(?:framed|gallery wall|wall panels?|display panels?)\b/i],
  ['storefront', /\b(?:storefronts?|shopfronts?|shop entrance|(?:glass|entry|entrance|retail) doors?|(?:shop|store) window)\b/i],
  ['counter', /\b(?:counter|service pass|kitchen pass)\b/i],
  ['shelf or table', /\b(?:shelf|shelves|tables?|tabletop|racks?|pedestal|plinth)\b/i],
  ['waiting line', /\b(?:queue|line of guests|greeting line)\b/i],
];

function layoutOf(text) {
  return LAYOUTS.find(([, re]) => re.test(String(text || '')))?.[0] || '';
}

const layoutOfPicture = (picture) => layoutOf(picture?.subject) || layoutOf(String(picture?.shows || '').split(/(?<=[.!?])\s/)[0]);

/** Words for the arrangement, not the object. A glass case is not what two pictures have in common. */
const LAYOUT_WORDS = new Set(tokens('glass display case museum vitrine stage counter shelf shelves table tabletop rack pedestal plinth wall panel gallery framed storefront shopfront entrance door window beside under inside holding hand'));

function alike(a, b) {
  const bag = (text) => new Set(tokens(text).filter((t) => !GENERIC_WORDS.has(t) && !LAYOUT_WORDS.has(t)));
  const [left, right] = [bag(a), bag(b)];
  if (!left.size || !right.size) return 0;
  return [...left].filter((t) => right.has(t)).length / Math.min(left.size, right.size);
}

const SIZE_OR_LOOK = new Set(tokens('small large giant huge big tiny miniature new newer old older modern natural painted finish detailed colorful single several two three four'));

/** The same thing twice in one story. Names and topic words are shared by every picture of it, so they do not count. */
function sameObject(shot, picture) {
  const topic = new Set(tokens(shot?.story));
  const bag = (text) => new Set(tokens(String(text || '').replace(/(?<![\w-])[A-Z][\w'’-]*/g, ' '))
    .filter((t) => !LAYOUT_WORDS.has(t) && !SIZE_OR_LOOK.has(t) && !topic.has(t)));
  const [left, right] = [bag(shot?.subject), bag(picture?.subject)];
  const both = [...left].filter((t) => right.has(t)).length;
  return both >= 2 && both / Math.min(left.size, right.size) >= 0.5;
}

/**
 * How much a shot would repeat pictures already in the episode.
 * 2: same layout and object in the same story, or a second hand-held phone anywhere.
 * 1: same layout or same object in the same story, or both in another story.
 */
function repeatLevel(shot, used = []) {
  const layout = layoutOf(shot?.subject);
  return used.reduce((level, picture) => {
    if (!layout || layoutOfPicture(picture) !== layout) {
      return picture.sameStory && sameObject(shot, picture) ? Math.max(level, 1) : level;
    }
    const same = alike(shot.subject, picture.subject);
    if (layout === 'phone' || (picture.sameStory && same >= 0.3)) return 2;
    return Math.max(level, picture.sameStory || same >= 0.5 ? 1 : 0);
  }, 0);
}

/** Pictures from other stories worth showing the reviewer beside this one. */
function closestPictures(shot, others = [], max = 3) {
  const layout = layoutOf(shot?.subject);
  return others
    .map((picture) => ({ picture, score: (layout && layoutOfPicture(picture) === layout ? 1 : 0) + alike(shot?.subject, picture.subject) }))
    .filter((row) => row.score >= 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((row) => row.picture);
}

const HELD_PHONE = /\b(?:hands?|fingers?)\b[^.]{0,40}\b(?:smart)?phones?\b|\b(?:smart)?phones?\b[^.]{0,30}\b(?:in|by) (?:an? |one )?(?:\w+ )?hand\b/i;

/** The same hand and phone again, going by what the reviewer says it saw. */
function repeatsHeldPhone(shows, used = []) {
  return HELD_PHONE.test(String(shows || '')) && used.some((picture) => HELD_PHONE.test(String(picture.shows || '')) || layoutOf(picture.subject) === 'phone');
}

/** Subjects whose meaning sits in text or on a screen, which a picture may not show readably. */
const SCREEN_OR_TEXT = /\b(?:smart)?phones?\b|\btablet\b|\b(?:mobile|planning) app\b|\bapp (?:screen|interface)\b|\b(?:schedule|calendar|timetable|itinerary)\b|\bprice (?:lists?|tags?|boards?|signs?)\b/i;
const dependsOnText = (subject) => SCREEN_OR_TEXT.test(String(subject || ''));

const NEGATED = /\b(?:no|not|without|never|avoid|free of)\b[^.;]*/gi;
const ASKS_FOR_TEXT = [
  /\b(?:readable|legible|clearly visible)\s+(?:\w+\s+){0,2}(?:text|times?|dates?|prices?|words|lettering|wording|titles?|labels?|signs?|signage)\b/i,
  /\b(?:shows?|showing|displays?|displaying|with|and)\s+(?:the\s+|event\s+|start\s+|generic\s+(?:blocks\s+and\s+)?)?(?:times|dates|prices|hours)\b/i,
  /\b\d{1,2}(?::\d{2})?\s*[ap]\.?m\b/i,
  /\$\s?\d/,
  /\b(?:labell?ed|reading|reads|says|saying|printed with)\s+["“‘']/i,
];

function asksForText(sentence) {
  const asked = String(sentence || '').replace(NEGATED, ' ');
  // "generic blocks and times only, with no readable text" still asks for times.
  return ASKS_FOR_TEXT.some((re) => re.test(asked));
}

/** Drop sentences asking for words, times or prices, which the reviewer must reject. */
function withoutTextRequests(text) {
  return String(text || '').split(/(?<=[.!?])\s+/).filter((sentence) => !asksForText(sentence)).join(' ').trim();
}

const ERA = /\b(an? )?(?:(vintage|antique|retro|old-fashioned|old-time|turn-of-the-century|archival|aged|yellowed|sepia(?:-toned)?|historic|historical|nostalgic|early-era|victorian|edwardian|mid-century|art deco)|(?:(?:from|of|in) (?:the )?)?((?:1[5-9]|20)\d\d)['’]?s?)(?:-(?:style|era|inspired))?(?![\w-])[ ,]*(\w)?/gi;

/** Remove an age or period the story never gives, so history is not invented. */
function withoutInventedEra(text, evidence = '') {
  const said = String(evidence).toLowerCase();
  return String(text || '').replace(ERA, (match, article, word, year, next = '') => {
    if (said.includes((word || year).toLowerCase())) return match;
    return `${article ? (/[aeiou]/i.test(next) ? 'an ' : 'a ') : ''}${next}`;
  }).replace(/\s+/g, ' ').replace(/\s+([,.;])/g, '$1').trim();
}

const mentionsEra = (text) => { ERA.lastIndex = 0; const found = ERA.test(String(text || '')); ERA.lastIndex = 0; return found; };

/** "redwood character sculpture" asks for a protected character. The product itself is the subject. */
function withoutCharacterWord(text) {
  return String(text || '')
    .replace(/\b(?:(?:disney|star wars|marvel|pixar|licensed|recognizable|beloved|iconic|famous)[ -]+)*characters?[ -]+(?=[a-z])(?!and\b|or\b|in\b|on\b|at\b|with\b|from\b|of\b)/gi, (match, at, whole) => (
      /\b(?:no|not|without|never|avoid|free of|or)\b[^.;]*$/i.test(whole.slice(Math.max(0, at - 70), at)) ? match : ''
    ))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Tight crops and textures lose the object, so ask for all of it. */
function withoutTightCrop(text) {
  return String(text || '')
    .replace(/\b(?:extreme|very tight|tight|macro)\s+(?=(?:photorealistic\s+)?(?:close|detail|view|shot|photo|crop))/gi, '')
    .replace(/\b(?:extreme|macro)\s+/gi, '')
    .replace(/\bdetail (photograph|photo|shot|view|image)\b/gi, '$1')
    .replace(/^close-?up of\s+/i, '')
    .replace(/\bclose-?up\b/gi, 'view')
    .replace(/\s+/g, ' ')
    .trim();
}
const isDetail = (text) => /\b(?:rough|hand-carved|surface|wood|grain)[\w -]{0,20}\b(?:texture|detail)\b|\btexture of\b/i.test(String(text || ''));

const CLOSED = /\b(?:closed|closing|closure|shuttered|vacant|vacated)\b/i;
const BARE = /\b(?:empty|empties|bare|sparse|sparsely)\b/i;
const SHOP = /\b(?:stores?|shops?|storefront|shopfront|retail|boutique|apparel|clothing|racks?|shelves|merchandise)\b/i;
const DINING = /\b(?:restaurant|cafe|café|lounge|bar|bakery|diner|buffet)\b/i;

/** What closed or empty looks like, in things a camera can see. */
function closedLook(subject) {
  const text = String(subject || '');
  const closed = CLOSED.test(text);
  if (!closed && !(BARE.test(text) && (SHOP.test(text) || DINING.test(text)))) return '';
  const start = `It is plainly ${closed ? 'closed' : 'nearly empty'}: the lights are off, the doors are shut, and no shoppers, guests or staff are there.`;
  const notice = closed ? ' One blank sheet of white paper is taped inside the glass of the door.' : '';
  if (DINING.test(text)) return `${start} Chairs are stacked on bare tables and the counter is clear.${notice}`;
  if (SHOP.test(text)) return `${start} Racks, tables and shelves are bare, with only two or three items left in the whole shop, and no mannequins.${notice}`;
  return `${start} The entrance is blocked by a plain closed gate or barrier.${notice}`;
}

const FIGURE = /\b(?:sculptures?|carvings?|figurines?|figures?|statues?|busts?|plush|toys?|dolls?)\b/i;

const PRICE_TIME_OR_SIGN = /\$\s?\d|\d\s?%|\b\d{1,2}(?::\d{2})?\s*[ap]\.?m\b|\b(?:notices?|signs?|signage|labels?|message|prompt|characters?)\b/i;
const LOOKS = /\b(?:original|newer|newest|older|made (?:of|from)|created .{0,20}from|salvaged|reclaimed|painted|carv\w+|natural|wood\w*|glass|metal|hardcover|photographs?|photos?|sketches|artwork|vessels?|empty|bare|sparse|gold|silver|colou?r\w*|full-body|snacks?|beverages)\b/i;

const plain = (text) => String(text || '').toLowerCase().replace(/[’‘]/g, "'").replace(/[“”"]/g, '').replace(/\s+/g, ' ').trim();

/** A quote counts only when the article really contains it and a picture may show it. */
function quotedFact(quote, article, usable = () => true) {
  const text = String(quote || '').replace(/\s+/g, ' ').replace(/^[\s"“”'‘]+|[\s"“”.;,]+$/g, '')
    .slice(0, 180);
  if (text.length < 12 || !plain(article).includes(plain(text))) return '';
  return PRICE_TIME_OR_SIGN.test(text) || !usable(text) ? '' : text;
}

/** The article's own words about how this subject looks, found without the writer. */
function lookFromArticle(article, subject, usable = () => true) {
  const about = new Set(tokens(subject));
  let best = '';
  let bestScore = 1;
  for (const sentence of String(article || '').split(/(?<=[.!?])\s+/)) {
    // The whole sentence when it can be used, otherwise the parts of it that can.
    const whole = sentence.length <= 180 ? quotedFact(sentence, article, usable) : '';
    for (const part of whole ? [whole] : sentence.split(/[,;:]\s+/)) {
      const fact = quotedFact(part, article, usable);
      if (!fact || !LOOKS.test(fact) || fact.split(' ').length < 5) continue;
      const score = new Set(tokens(fact).filter((t) => about.has(t))).size;
      // The shortest wording with the same match keeps the rest of the story out of the picture.
      if (score > bestScore || (best && score === bestScore && fact.length < best.length)) { best = fact; bestScore = score; }
    }
  }
  return best;
}

module.exports = {
  FIGURE,
  closedLook,
  closestPictures,
  dependsOnText,
  layoutOf,
  lookFromArticle,
  mentionsEra,
  quotedFact,
  repeatLevel,
  isDetail,
  repeatsHeldPhone,
  withoutCharacterWord,
  withoutInventedEra,
  withoutTextRequests,
  withoutTightCrop,
};
