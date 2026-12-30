'use strict';

/**
 * Rules shared by choosing, drawing and reviewing podcast stills:
 * layouts that repeat, wording that contradicts the reviewer, eras the article
 * never mentions, and places that must look closed.
 */

const { GENERIC_WORDS, attractionsIn, charactersIn, tokens, venueLooks } = require('./stillSubjects');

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
 * Whole scenes a viewer remembers. A second one in the same story looks like the first
 * coming back, whatever the furniture, decor or viewpoint.
 */
const SCENES = [
  ['performance', /\b(?:choirs?|orchestra|concert|musicians?|singers?|audience|lectern|podium|music stands?|stage|perform(?:s|ing|ance|ers?))\b/i],
  ['food pickup', /\bpick-?up (?:counter|shel(?:f|ves|ving)|area|window|station|point|zone)\b|\b(?:takeout|to-go|food|meal|order) bags?\b(?![^.]*\b(?:tables?|bench|carr(?:y|ies|ied|ying)|poolside)\b)|\b(?:kitchen|service) (?:pass|window)\b|\bbagged (?:orders?|meals?|food)\b/i],
  ['waiting line', /\b(?:line|queue) of (?:\w+ )?(?:guests|visitors|people)\b|\b(?:greeting|waiting) line\b/i],
  ['storefront', LAYOUTS.find(([name]) => name === 'storefront')[1]],
];

/** The thing a description leads with, before its surroundings. */
function mainPart(text) {
  const value = String(text || '');
  const cut = value.split(/[.;,]|\s(?:with|beside|outside|near|after|before|behind|next to|leaving|in front of|facing)\s/i)[0].trim();
  return cut.split(/\s+/).length > 1 ? cut : value;
}

function sceneOf(text) {
  const main = mainPart(text);
  return SCENES.map(([name, re]) => [name, main.search(re)]).filter(([, at]) => at >= 0).sort((a, b) => a[1] - b[1])[0]?.[0] || '';
}

const leadsWith = (picture) => [picture?.shows, picture?.subject].filter(Boolean);

const FIGURE = /\b(?:sculptures?|carvings?|figurines?|figures?|statues?|busts?|plush|toys?|dolls?)\b/i;
const NO_SHAPE = 'abstract(?:-looking)?|shapeless|formless|free-?form|amorphous|stump(?:-like)?|unfinished|half-finished|uncarved|raw|twist(?:ed|ing)|flame-like|wave-like';
const PIECE = 'sculptures?|carvings?|figurines?|statues?|busts?|forms?|blocks?|pieces?|figures?|contours?|logs?|stumps?|trunks?';
const SHAPELESS = new RegExp(`\\b(?:${NO_SHAPE})\\b[^.;]{0,60}\\b(?:${PIECE})\\b|\\b(?:${PIECE})\\b[^.;]{0,40}\\b(?:${NO_SHAPE})(?![\\w-])|\\brough(?:[ -]hewn)?\\s+(?:[\\w-]+\\s+)?(?:forms?|blocks?|shapes?|pieces?|figures?|logs?)\\b`, 'i');

/** What a piece stands on says nothing about its own shape. */
const STANDS_ON = /\b(?:on|atop|upon)\s+(?:(?!on\b)[\w-]+,?\s+){0,4}?(?:stumps?|logs?|blocks?|slabs?|trunks?|bases?|pedestals?|plinths?|stands?|branch(?:es)?)\b/gi;
/** Words that take a figure back, and pictures hanging behind the piece. */
const NOT_THE_PIECE = /\b(?:rather than|instead of|vaguely|possibly|perhaps|maybe|might|could|suggest\w*|hint\w*|indistinct|framed)\b[^.;,]*/gi;
const CLEAR_FIGURE = /\b(?:bears?|owls?|eagles?|hawks?|herons?|ducks?|swans?|penguins?|flamingos?|parrots?|kingfishers?|hummingbirds?|birds?|fox(?:es)?|wol(?:f|ves)|rabbits?|bunn(?:y|ies)|hares?|deer|moose|elk|squirrels?|raccoons?|beavers?|otters?|turtles?|tortoises?|frogs?|alligators?|crocodiles?|lizards?|snakes?|dogs?|cats?|horses?|lions?|tigers?|elephants?|giraffes?|monkeys?|gorillas?|fish|dolphins?|whales?|sharks?|dragons?|helmets?|mermaids?|angels?)(?![\w-])/i;

/**
 * A figure described as a stump, a block or an abstract form, in a story that never says the work is abstract.
 * Not when the reviewer first names what the piece is, such as an owl.
 */
function isShapeless(shows, evidence = '') {
  if (/\babstract\b/i.test(String(evidence || ''))) return false;
  const text = String(shows || '').replace(NEGATED, ' ').replace(STANDS_ON, ' ');
  const found = SHAPELESS.exec(text);
  if (!found) return false;
  const pieces = text.slice(0, found.index + found[0].length).replace(NOT_THE_PIECE, ' ');
  return !CLEAR_FIGURE.test(pieces) && !charactersIn(pieces).length;
}

const NAMEABLE = /\b(?:animals?|bears?|owls?|birds?|fox(?:es)?|rabbits?|hares?|turtles?|dogs?|cats?|horses?|lions?|elephants?|fish|whales?|dragons?|heron|wol(?:f|ves)|wom[ae]n|m[ae]n|person|people|angels?|helmets?|masks?|ships?|castles?|trees?|cars?|trains?|flowers?|santas?|snowm[ae]n)\b|\bshaped like\b/i;
const UNNAMED_FIGURE = /\b(?:(?:figures?|character)\s+)?(sculptures?|carvings?|figurines?)\b/i;

/** A carving with no stated shape is drawn as a stump, so one that is no character is asked for as an animal. */
function withClearShape(subject, evidence = '') {
  const text = String(subject || '');
  if (!UNNAMED_FIGURE.test(text) || NAMEABLE.test(text) || charactersIn(text).length || /\babstract\b/i.test(String(evidence || ''))) return text;
  return text.replace(UNNAMED_FIGURE, 'animal $1');
}

const share = (a, b) => a.some((name) => b.includes(name));

/** Two pictures of one story that show the same scene, ride or landmark, or a figure of the same character. */
function sameScene(text, picture) {
  const main = mainPart(text);
  const scene = sceneOf(text);
  const seen = leadsWith(picture);
  return Boolean((scene && seen.map(sceneOf).find(Boolean) === scene)
    || seen.some((other) => share(attractionsIn(main), attractionsIn(mainPart(other)))
      || (FIGURE.test(main) && FIGURE.test(mainPart(other)) && share(charactersIn(main), charactersIn(mainPart(other))))));
}

/**
 * How much a shot would repeat pictures already in the episode.
 * 2: same scene, or same layout and object, in the same story, or a second hand-held phone anywhere.
 * 1: same layout or same object in the same story, or both in another story.
 */
function repeatLevel(shot, used = []) {
  const layout = layoutOf(shot?.subject);
  return used.reduce((level, picture) => {
    if (picture.sameStory && sameScene(shot?.subject, picture)) return 2;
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

/** A picture of the same story showing the same scene, going by what the reviewer says it saw. */
const repeatsScene = (shows, siblings = []) => Boolean(shows) && siblings.some((picture) => sameScene(shows, picture));

/** Subjects whose meaning sits in text or on a screen, which a picture may not show readably. */
const SCREEN_OR_TEXT = /\b(?:smart)?phones?\b|\btablet\b|\b(?:mobile|planning) app\b|\bapp (?:screen|interface)\b|\b(?:schedule|calendar|timetable|itinerary)\b|\bprice (?:lists?|tags?|boards?|signs?)\b/i;
const dependsOnText = (subject) => SCREEN_OR_TEXT.test(String(subject || ''));

/**
 * Stories about ordering food show an everyday place. Only something about the order
 * itself, such as bags, a pickup shelf or a phone in use, tells the viewer what the story is.
 */
const ORDERING = /\b(?:mobile[- ]order\w*|order(?:ing|s)? ahead|online order\w*|food (?:pick-?up|delivery))\b/i;
const ORDER_CUE = /\bbag(?:s|ged)?\b|\bpick-?up shel(?:f|ves|ving)\b|\b(?:smart)?phones?\b|\b(?:takeout|takeaway|take-out|to-go)\b/i;
const isAboutOrdering = (text) => ORDERING.test(String(text || ''));
const showsOrder = (text) => ORDER_CUE.test(String(text || '').replace(NEGATED, ' '));

/** One phone in use where the food is may stand for ordering. A second one in the episode is a repeat. */
const isOnlyPhone = (shot, used = []) => isAboutOrdering(shot?.story) && layoutOf(shot?.subject) === 'phone'
  && /\b(?:hands?|hold(?:s|ing)?|held|us(?:es|ing))\b/i.test(shot.subject) && /\b(?:counter|restaurant|dining|pick-?up|table)\b/i.test(shot.subject)
  && !used.some((picture) => layoutOf(picture.subject) === 'phone' || HELD_PHONE.test(String(picture.shows || '')));

/** Buildings an image model draws right from the name alone. */
const LANDMARK = /\b(?:cinderella castle|spaceship earth|tree of life|tower of terror|hollywood tower hotel|expedition everest|space mountain|haunted mansion|tron)\b/i;
const BUILDING_WORDS = 'buildings?|pavilions?|fa[cç]ades?|exteriors?|structures?|entrances?|forecourts?|domes?|towers?|roofs?|canop(?:y|ies)|headquarters';
const NOT_A_MODEL = '(?![\\w-])(?!\\s+(?:sculptures?|carvings?|figurines?|models?|replicas?|toys?|ornaments?|cakes?)\\b)';
const BUILDING = new RegExp(`\\b(?:${BUILDING_WORDS})${NOT_A_MODEL}`, 'i');
const SHAPE_WORDS = 'circular|round|rounded|domed|dome-shaped|dome-like|spherical|cylindrical|geometric|geodesic|angular|curved|curving|oval|triangular|hexagonal|octagonal|pyramid-shaped|disc-shaped|saucer-shaped|conical|sweeping|swooping|castle-like|low-slung|towering';
const LOOK_WORDS = 'silver|metallic|white|black|blue|red|green|purple|gold|golden|glass|steel|metal|stone|timber|timber-and-stone|brick|concrete|wooden|rustic|futuristic|gothic|ornate|[\\w-]+-(?:style|inspired|themed)';
const STATED_LOOK = new RegExp(`\\b(?:${SHAPE_WORDS}|${LOOK_WORDS})(?![\\w-])`, 'gi');
const SHOPFRONT = /\b(?:stores?|shops?|storefronts?|shopfronts?|boutiques?)\b/i;

const sentencesOf = (text) => String(text || '').split(/(?<=[.!?])\s+/);
/** The article counts only where it is describing a building. */
const describesBuilding = (word, evidence) => sentencesOf(evidence).some((sentence) => BUILDING.test(sentence)
  && new RegExp(`\\b${word.replace(/[-]/g, '[- ]')}\\b`, 'i').test(sentence));

/**
 * A guess at a building's shape, color or material becomes an invented building.
 * Those words stay only when the article gives them or everyone knows the landmark.
 */
function withoutInventedLook(text, evidence = '') {
  const strip = (words, reach) => (sentence) => sentence.replace(
    new RegExp(`(\\ban? )?\\b(${words}),?(?: and)?\\s+(?=(\\w))(?=(?:[\\w:'’.-]+\\s+){0,${reach}}(?:${BUILDING_WORDS})${NOT_A_MODEL})`, 'gi'),
    (match, article, word, next) => (describesBuilding(word, evidence) ? match : article ? (/[aeiou]/i.test(next) ? 'an ' : 'a ') : '')
  );
  const [shape, look] = [strip(SHAPE_WORDS, 8), strip(LOOK_WORDS, 3)];
  return sentencesOf(text).map((sentence) => {
    if (!BUILDING.test(sentence) || LANDMARK.test(sentence)) return sentence;
    const plainer = shape(shape(sentence));
    return SHOPFRONT.test(sentence) ? plainer : look(look(plainer));
  }).join(' ').replace(/\s+/g, ' ').trim();
}

/** What the writer says a real place looks like, unless it guesses at a building. */
function knownLook(place, evidence = '') {
  const text = String(place || '');
  if (!BUILDING.test(text) || LANDMARK.test(text)) return text;
  return (text.match(STATED_LOOK) || []).every((word) => describesBuilding(word, evidence)) ? text : '';
}

const ONLY_LIGHT = new Set(tokens('ride attraction night nighttime evening dusk lit illuminated glowing empty quiet wide view full complete exterior outside'));

/** The outside of a real building few people could describe, which would be drawn wrong. */
function isUnknownBuilding(subject) {
  const main = mainPart(subject).split(/\s(?:under|beneath|below|inside|on|in)\s/i)[0];
  if (LANDMARK.test(main) || SHOPFRONT.test(main) || venueLooks(subject) || /\b(?:interior|inside|indoors?|lobby)\b/i.test(main)) return false;
  if (BUILDING.test(main)) return true;
  const rides = attractionsIn(main);
  return rides.length > 0 && tokens(rides.reduce((text, ride) => text.toLowerCase().replace(ride, ' '), main)).every((t) => ONLY_LIGHT.has(t));
}

/** The reviewer's own words say the picture is the outside of a named ride few could describe. */
function showsUnknownBuilding(shows) {
  const main = mainPart(sentencesOf(shows)[0]);
  return /\b(?:buildings?|pavilions?|fa[cç]ades?|exteriors?)(?!\w)/i.test(main) && attractionsIn(main).length > 0 && !LANDMARK.test(main);
}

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

/** "redwood character sculpture" names nobody, so a character the story never mentions could appear. The product itself is the subject. */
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

/** Outfits and features that give a character away without its name. */
const COSTUME = /\b(?:helmet(?:ed)?|visor|mask(?:ed)?|cape|cloak|armou?r(?:ed)?|(?:storm|clone)?troopers?|light ?sab(?:er|re)s?|droid|bounty hunter|jedi|sith|princess|marionette|wooden boy|(?:mouse|round|big) (?:black )?ears|white gloves)\b/i;

/** A described character is a request for it in other words, which is never sent after a refusal. */
const hintsAtCharacter = (text) => COSTUME.test(String(text || ''));

/** Article wording about one character describes only that one, even when the quote leaves the name out. */
function fitsShownCharacters(quote, article, shown = []) {
  const wanted = plain(quote);
  const sentence = String(article || '').split(/(?<=[.!?])\s+/).find((part) => plain(part).includes(wanted)) || '';
  if (!charactersIn(sentence).length) return true;
  const named = charactersIn(quote);
  return named.length ? named.every((name) => shown.includes(name)) : !hintsAtCharacter(quote);
}

/** A complaint that a picture is not a Disney or Star Wars character. It never has to be one. */
const LICENSED = /\b(?:characters?|disney|star wars|marvel|pixar)\b/i;
const FALLS_SHORT = /\b(?:generic|not|rather than|instead of|lacks?|lacking|without|no|contradicts?|missing|fails?|original|does ?n['’]t|is ?n['’]t|are ?n['’]t)\b/i;
/** The opposite complaint: a character that should not be there. */
const UNINVITED = /\b(?:never mention\w*|not mention\w*|not (?:named|part of)|unrelated|added|adds|extra|not allowed)\b/i;
/** Damage to the picture itself, which counts whoever is shown. */
const DAMAGED = /\b(?:cropped|cut off|distorted|malformed|melted|floating|merged)\b/i;
/** Other words about the object do not matter here. Its shape has a check of its own. */
const wantsCharacter = (issue) => {
  const text = String(issue || '');
  return (LICENSED.test(text) || charactersIn(text).length > 0) && FALLS_SHORT.test(text) && !UNINVITED.test(text) && !DAMAGED.test(text);
};

/** A complaint that a picture shows a known character. It counts only for characters the story never mentions. */
const objectsToCharacter = (issue, allowed = []) => {
  const names = charactersIn(issue);
  return !DAMAGED.test(issue) && !UNINVITED.test(String(issue || '').replace(/not allowed/gi, '')) && /\b(?:recogni[sz]able|licensed|copyright\w*|trademark\w*|characters?|protected|not allowed)\b/i.test(issue)
    && names.length > 0 && names.every((name) => allowed.includes(name));
};

const MARK = /\b(?:logos?|emblems?|insignias?|symbols?|markings?|marks?|lettering|text|placards?|labels?|decals?)\b/i;
const ON_A_SHIP = /\b(?:funnels?|smokestacks?|hulls?|bows?|sterns?|ships?|vessels?)\b/i;
const TOO_SMALL = /\b(?:text-like|illegible|unreadable|indistinct|tiny|faint|blurred|small)\b/i;
const NOTICEABLE = /\b(?:large|huge|oversized|prominent(?:ly)?|dominat\w+|readable (?:text|words?|names?|lettering|brand\w*)|legible|clearly|brand(?:ed|ing)?)\b/i;

/** One rule for tiny marks: an emblem on a ship or a card nobody can read is part of the real object, not a fault. */
const isIncidentalMark = (issue) => MARK.test(String(issue || '')) && !NOTICEABLE.test(issue) && (ON_A_SHIP.test(issue) || TOO_SMALL.test(issue));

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
  fitsShownCharacters,
  hintsAtCharacter,
  isAboutOrdering,
  isDetail,
  isIncidentalMark,
  isOnlyPhone,
  isShapeless,
  isUnknownBuilding,
  knownLook,
  layoutOf,
  lookFromArticle,
  mentionsEra,
  objectsToCharacter,
  quotedFact,
  repeatLevel,
  repeatsHeldPhone,
  repeatsScene,
  sceneOf,
  showsOrder,
  showsUnknownBuilding,
  wantsCharacter,
  withClearShape,
  withoutCharacterWord,
  withoutInventedEra,
  withoutInventedLook,
  withoutTextRequests,
  withoutTightCrop,
};
