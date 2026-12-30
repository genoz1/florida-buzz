'use strict';

/**
 * Visual briefs for podcast YouTube stills.
 * One brief per story holds a menu headline and several distinct, concrete
 * shots. Generation and review both read the same shot.
 */

const {
  CHARACTER_RE,
  STOP,
  attractionsIn,
  charactersIn,
  completeSubject,
  escapeRe,
  isAbstractTopic,
  isPlaceOrBrand,
  isVenueName,
  keepingVenues,
  maskCharacters,
  maskVenues,
  meaningfulTokens,
  promptVenueNames,
  subjectCore,
  subjectProblem,
  titleTopic,
  tokens,
  venueLooks,
} = require('./stillSubjects');
const {
  FIGURE,
  closedLook,
  dependsOnText,
  fitsShownCharacters,
  isAboutOrdering,
  isDetail,
  isOnlyPhone,
  isUnknownBuilding,
  knownLook,
  lookFromArticle,
  mentionsEra,
  quotedFact,
  repeatLevel,
  showsOrder,
  withClearShape,
  withoutCharacterWord,
  withoutInventedEra,
  withoutInventedLook,
  withoutTextRequests,
  withoutTightCrop,
} = require('./stillRules');

const BRIEF_VERSION = 5;
// Pictures accepted by an earlier reviewer can be checked again.
const REVIEW_VERSION = 5;
const STILL_SIZE = '1536x864';
const MAX_SHOTS = 6;

const LIGHTING = {
  daylight: 'Natural daylight with neutral white balance and true-to-life colors.',
  evening: 'Early evening light with realistic ambient lighting and balanced, natural colors.',
  night: 'Nighttime with the real lighting of the location, balanced exposure and natural colors.',
  indoor: 'Realistic indoor lighting with neutral white balance and true-to-life colors.',
};

const STILL_STYLE = [
  'Photorealistic editorial travel photograph that looks like a real camera photo.',
  'Wide 16:9 composition with the whole subject clearly visible, complete and uncropped, at its normal real-life size, with room around the edges.',
  'Show only this one subject in its own real setting. Do not combine different locations.',
  'Any visitors are small, anonymous, and in the background. No posed people, crowds, or close-up faces.',
  'Never invent a building, sign, or landmark, or a title, name or logo for a real product. When the real place is hard to show exactly, keep the whole subject in front and the background softly out of focus.',
  'Food, products and packaging have ordinary shapes and plain surfaces with no brand names or readable words.',
  'No captions, readable signs, large logos, watermarks, or borders.',
].join(' ');

const PARKS = [
  [/magic kingdom/i, 'Magic Kingdom'],
  [/\bepcot\b/i, 'EPCOT'],
  [/hollywood studios/i, "Disney's Hollywood Studios"],
  [/animal kingdom/i, "Disney's Animal Kingdom"],
  [/disney springs/i, 'Disney Springs'],
  [/boardwalk/i, "Disney's BoardWalk"],
  [/blizzard beach/i, "Disney's Blizzard Beach"],
  [/typhoon lagoon/i, "Disney's Typhoon Lagoon"],
];

const PERSON_CUE = /\b(actor|actress|singer|star|celebrity|ceo|executive|president|chairman|imagineer|artist|artists|author|narrator|host|comedian|musician|performer|performers|director|chef)\b/i;

function clean(value, max = 400) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function overlap(a, b) {
  const left = new Set(tokens(a));
  const right = new Set(tokens(b));
  if (!left.size || !right.size) return 0;
  let hit = 0;
  for (const t of left) if (right.has(t)) hit += 1;
  return hit / Math.min(left.size, right.size);
}

function normalizeDestination(text) {
  return String(text || '').replace(/\bWalt Disney World(?: Resort)?\b/gi, 'Disney World Resort');
}

function avoidPattern(avoid = []) {
  const names = [...new Set(avoid.map((n) => clean(n, 80)).filter((n) => n.length >= 3))]
    .sort((a, b) => b.length - a.length);
  if (!names.length) return null;
  return new RegExp(`\\b(?:${names.map(escapeRe).join('|')})(?:['’]s)?\\b`, 'gi');
}

/** Characters the story or its article names. Only these may be shown. */
function storyCharacters(story, sources = []) {
  return charactersIn(storyEvidence(story, sources));
}

/** Names a real person, or a character that is not in `allowed`. */
function mentionsAvoided(text, avoid = [], allowed = []) {
  const value = maskCharacters(maskVenues(normalizeDestination(text), avoid), allowed);
  CHARACTER_RE.lastIndex = 0;
  if (CHARACTER_RE.test(value)) {
    CHARACTER_RE.lastIndex = 0;
    return true;
  }
  const pattern = avoidPattern(avoid);
  return Boolean(pattern && pattern.test(value));
}

function stripAvoided(text, avoid = [], allowed = []) {
  const pattern = avoidPattern(avoid);
  const value = keepingVenues(normalizeDestination(text), avoid, (masked) => {
    const plain = masked.replace(CHARACTER_RE, (name) => (maskCharacters(name, allowed).trim() ? ' ' : name));
    return pattern ? plain.replace(pattern, ' ') : plain;
  });
  return value.replace(/(^|\s)['’]s\b/g, ' ').replace(/\s+/g, ' ').replace(/^[\s,;:'’-]+|[\s,;:'’-]+$/g, '').trim();
}

function lightingFor(text) {
  const t = String(text || '').toLowerCase();
  if (/\b(night|nighttime|after hours|after dark|midnight|fireworks|late-night)\b/.test(t)) return 'night';
  if (/\b(evening|evenings|twilight|dusk|sunset|later hours|later closing|staying open later|extended operating hours)\b/.test(t)) return 'evening';
  if (/\b(indoor|indoors|interior|lobby|gallery|museum|exhibit|exhibition|restaurant|buffet|guest room|suite|shop floor|storefront interior)\b/.test(t)) return 'indoor';
  return 'daylight';
}

function normalizeLighting(value, fallbackText = '') {
  const key = String(value || '').toLowerCase().trim();
  return LIGHTING[key] ? key : lightingFor(fallbackText);
}

function locationFor(text) {
  let best = 'Disney World Resort';
  let bestCount = 0;
  for (const [re, name] of PARKS) {
    const count = (String(text || '').match(new RegExp(re.source, 'gi')) || []).length;
    if (count > bestCount) { best = name; bestCount = count; }
  }
  return best;
}

function storyEvidence(story, sources = []) {
  return [story, ...sources.map((s) => `${s.title || ''} ${s.summary || ''} ${s.article || ''}`)].join(' ');
}

const withoutArticles = (sources) => sources.map(({ article, ...source }) => source);

function isGrounded(text, evidence) {
  const hay = new Set(tokens(evidence));
  const words = tokens(text);
  if (!words.length) return false;
  if (words.some((w) => hay.has(w))) return true;
  return PARKS.some(([re]) => re.test(text) && re.test(evidence));
}

const HEADLINE_TRAIL = /\s+(a|an|and|at|for|from|in|of|on|the|to|with|or|as|by|is|are|its|amid|after|before|over|into|about)$/i;

function fitHeadline(value, max = 64) {
  let text = clean(value, 200).replace(/[“”"]/g, '').replace(/[.!]+$/, '');
  if (text.length <= max) return text;
  const head = text.split(/\s*[:|—–]\s*|\s+-\s+/)[0];
  if (head.length >= 12 && head.length <= max) return head;
  const words = text.split(' ');
  let out = '';
  for (const w of words) {
    if ((out ? out.length + 1 : 0) + w.length > max) break;
    out = out ? `${out} ${w}` : w;
  }
  while (HEADLINE_TRAIL.test(out)) out = out.replace(HEADLINE_TRAIL, '');
  return out.replace(/[,;:]+$/, '');
}

function titleCase(text) {
  return text.split(' ').map((w, i) => {
    if (/[A-Z]/.test(w.slice(1)) || /^[A-Z]/.test(w)) return w;
    if (i > 0 && /^(a|an|and|at|for|from|in|of|on|or|the|to|with)$/.test(w)) return w;
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join(' ');
}

const NOT_A_SUBJECT = /^(i|i'm|i’m|disney|disney world|walt disney world|walt disney world resort|florida buzz|the florida buzz|geno|orlando|florida|california|anaheim|america|united states|u\.s|monday|tuesday|wednesday|thursday|friday|saturday|sunday|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|may|june|july|august|september|october|november|december|christmas|halloween|new year|new year's eve|new year’s eve|new year's day|new year’s day|cast members?|wdwnt|wdw news today|mickey visit|mickeyvisit|micechat|laughing place|inside the magic|disney fanatic|disney food blog|blogmickey|all ears|allears|wdw magic|wdwmagic|orlando sentinel|abc|cbs|nbc|fox|cnn|youtube|instagram|tiktok|facebook|reddit|x|twitter|hbo|hbo max|netflix|my disney experience|disney\+|disney plus|the walt disney company|walt disney imagineering|imagineering|disney legend|star wars|marvel|pixar|lightning lane|lightning lane premier pass|premier pass|fastpass|fastpass\+|mobile order|mobile orders|early entry|extended evening hours|dining plan|disney dining plan|genie\+|disneyland|disneyland resort|universal|universal orlando)$/i;

const PERSON_AFTER = /^(?:['’]s)?\s+(?:was|is|said|says|told|greets|greeted|spoke|narrat\w*|perform\w*|appear\w*|visit\w*|spent|served|joined|will|has been|announced|shared|explained|wrote|created|designed|carved|made|hosts|hosted|stars|starred|sang|sings|returns as|and (?:his|her|their))\b/i;
const PERSON_BEFORE = /\b(?:actor|actress|singer|star|celebrity|ceo|executive|president|chairman|imagineer|artist|artists|sculptor|sculptors|author|narrator|host|comedian|musician|performer|performers|director|chef|legend|by|with|featuring|starring|brothers|sisters|couple)\s*$/i;

/** Names that read like people in this text. */
function likelyPeople(text) {
  const people = new Set();
  const value = String(text || '');
  const re = /\b([A-Z][a-z’'-]+(?:\s+(?:and\s+)?[A-Z][a-z’'-]+){1,3})\b/g;
  let m;
  while ((m = re.exec(value))) {
    // Headlines capitalize the verb too: "Simu Liu Greets EPCOT Guests".
    const acts = m[1].match(/^(\S+\s+\S+(?:\s+\S+)?)\s+(?:Greets|Visits|Performs|Narrates|Hosts|Joins|Says|Shares|Sings|Meets|Stars)\b/);
    const name = (acts ? acts[1] : m[1]).replace(/['’]s$/, '');
    if (charactersIn(name).length || PLACE_WORD.test(name) || isVenueName(name) || PARKS.some(([r]) => r.test(name)) || NOT_A_SUBJECT.test(name)) continue;
    const before = value.slice(Math.max(0, m.index - 30), m.index);
    const after = value.slice(m.index + name.length, m.index + name.length + 30);
    const possessive = /^['’]s\s+(?:new\s+)?(?:book|work|show|performance|film|movie|career|album|song|role|visit|appearance|art|collection|design|story|life)/i.test(after);
    if (PERSON_AFTER.test(after) || PERSON_BEFORE.test(before) || possessive || acts) people.add(name);
  }
  return [...people];
}

/** Capitalized names in a typed direction that are no character, place or known brand. */
const possiblePeople = (note) => (String(note || '').match(/\b[A-Z][a-z’'-]+(?:\s+[A-Z][a-z’'-]+){1,3}\b/g) || [])
  .filter((name) => !charactersIn(name).length && !PLACE_WORD.test(name) && !isVenueName(name) && !PARKS.some(([r]) => r.test(name)) && !NOT_A_SUBJECT.test(name));

const PLACE_WORD = /\b(resort|hotel|inn|lodge|club|studios|kingdom|springs|boardwalk|lagoon|lake|beach|world|land|street|square|plaza|gardens?|theatre|theater|pavilion|marketplace|mercantile|shop|store|gallery|art|cafe|café|restaurant|lounge|bar|grill|kitchen|bakery|tavern|hall|center|centre|mountain|mountains|castle|coaster|railway|railroad|express|safari|safaris|cruise|line|ship|parade|festival|processional|hours|tales|presents|display|exhibit|collection|tower|bay|island|islands|river|falls|trail|village|town|city|park|parks|experience|adventure|ride|run|tour|rewind|galaxy|journey|voyage|quest|expedition|flight|show|concert|party|night|nights|week|day|days|museum|house|manor|palace|mansion|tree|earth|spaceship|tron|monorail|skyliner|train|station|bridge|gate|entrance|pool|spa|suite|room|rooms|market|bazaar|emporium|boutique|outlet|factory|works|lab|academy|school|university|college|airport|terminal|port|harbor|harbour|pier|dock|wharf|quay|canal|cove|point|peak|ridge|valley|canyon|forest|jungle|oasis|meadow|field|fields|farm|ranch|camp|campground|cabins?|villas?|cottages?|bungalows?|tower|towers|grand|royal|polynesian|contemporary|wilderness|caribbean|riviera|coronado|yacht|swan|dolphin|saratoga|key west|port orleans|pop century|all-star|art of animation|animal kingdom lodge)\b/i;

/** Capitalized names in order of frequency, then first appearance. */
function namedPhrases(text) {
  const found = new Map();
  const re = /\b(?:[A-Z][\w’'&-]*|[A-Z]{2,})(?:\s+(?:(?:of|the|and|&|de|at)\s+)?(?:[A-Z][\w’'&-]*))*/g;
  for (const sentence of String(text || '').split(/(?<=[.!?:;])\s+/)) {
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(sentence))) {
      let phrase = m[0].replace(/[’']s$/, '').replace(/[-’']+$/, '').trim();
      if (m.index === 0) {
        const parts = phrase.split(' ');
        if (parts.length === 1) continue;
        if (STOP.has(parts[0].toLowerCase()) || /^(So|Now|Then|First|Next|Over|Another|Select|Fans|Guests|Visitors|Collectors|Nearby|Plus|Meanwhile|Here|There|This|That|It|If|When|While|Also|And|But|According|Under|During|Since|Both|Some|Many|Most|Other|Each|Every|Today|Tonight|Yesterday|Tomorrow|Holiday|Complimentary|Disney’s|Disney's)$/i.test(parts[0]) && parts[0] !== 'Disney’s' && parts[0] !== "Disney's") {
          phrase = parts.slice(1).join(' ');
        }
      }
      phrase = phrase.replace(/^(of|the|and|at)\s+/i, '').trim();
      for (const piece of phrase.split(/\s+(?:and|at)\s+(?=[A-Z])/)) {
        const name = piece.trim();
        if (name.length < 3 || NOT_A_SUBJECT.test(name)) continue;
        const key = name.toLowerCase();
        const row = found.get(key) || { phrase: name, count: 0, index: found.size };
        row.count += 1;
        found.set(key, row);
      }
    }
  }
  return [...found.values()].sort((a, b) => b.count - a.count || a.index - b.index).map((r) => r.phrase);
}

const OBJECT_NOUNS = 'display|displays|exhibit|exhibits|exhibition|sculpture|sculptures|carving|carvings|book|books|snack|snacks|dessert|desserts|cupcake|cupcakes|cookie|cookies|pretzel|pretzels|beverages|drinks|popcorn buckets?|sippers?|merchandise|apparel|collection|coaster|coasters|ride|rides|attraction|attractions|stage|theater|theatre|restaurant|buffet|breakfast|lounge|bar|cafe|café|bakery|hotel|lobby|pool|suite|rooms?|shop|store|gallery|marketplace|pavilion|pyramid|ship|ships|boat|boats|monorail|train|parade|float|floats|fireworks|gingerbread|decorations|decor|tree|trees|safari|queue|entrance|bridge|lagoon|lake|beach|garden|gardens|festival|concert|bins?|trash cans?|counter|model|models|mural|statue|construction|building|castle|mountain|carousel|track|canopy|menu|meal|food|artifacts|ornaments?|lights|wreaths?|kiosk|kiosks|bus|buses|transportation|transport|pathway|walkway|promenade|plaza|courtyard|fountain|sign|signage|labels?|plush|toys?|figurines?|pins?|jerseys?|tumblers?|mugs?|ears|hats?|shirts?|bags?|artwork|paintings?|prints?|posters?|candles?|choir|orchestra|balloons?|lanterns?|pumpkins?';
const OBJECT_RE = new RegExp(`\\b((?:[a-z][a-z-]+\\s){0,2}(?:${OBJECT_NOUNS}))\\b`, 'gi');
const WEAK_MODIFIER = /^(same|other|whole|big|small|smaller|usual|real|own|main|next|old|good|great|nice|pretty|very|such|each|every|its|his|her|their|our|your|my|this|that|these|those|some|any|no|one|two|new|has|have|had|was|were|is|are|be|been|with|from|into|onto|about|around|near|like|than|then|also|just|only|even|still|more|most|less|few|many|much|all|both|select|final|former|current|future|optional|complimentary|paid|free|added|extra|several|various|different|similar|another|every|either|neither|which|what|whose|where|when|while|during|through|between|across|along|behind|beside|beyond|within|without|under|over|above|below|before|after|since|until|per|via|says|said|see|sees|saw|get|gets|got|make|makes|made|take|takes|took|use|uses|used|visit|visits|visited|offer|offers|offered|include|includes|included|including|feature|features|featured|featuring|bring|brings|brought|show|shows|showed|keep|keeps|kept|find|finds|found|give|gives|gave|want|wants|wanted|need|needs|needed|miss|misses|missed|love|loves|loved|enjoy|enjoys|enjoyed|try|tries|tried|buy|buys|bought|sell|sells|sold|open|opens|opened|close|closes|closed|return|returns|returned|arrive|arrives|arrived|add|adds|added|change|changes|changed|called|named|known|listed|reported|according|available|popular|favorite|favourite|major|minor|key|top|best|worst|better|worse|larger|bigger|longer|shorter|higher|lower|earlier|later|latest|recent|upcoming|annual|daily|weekly|monthly|yearly|disney|walt|world|florida|orlando|park|parks|resort|resorts|guest|guests|visitors|fans|people|and|or|but|nor|for|yet|so|a|an|the|to|of|in|on|at|by|as|if|it|we|they|you|i|he|she|who|whom|can|could|may|might|must|shall|should|will|would|do|does|did|not|no|yes|too|up|out|off|down|here|there|now|again|once|twice|always|never|often|sometimes|usually|really|actually|quite|rather|almost|nearly|enough|already|soon|later|ago|today|tonight|confirm|participating|highlights|highlight|themed|seasonal|limited|available|nearby|nearby|nearby|specific|certain|particular|various|multiple|numerous|countless|several|dozen|dozens|hundreds|thousands|millions|total|entire|full|half|partial|complete|whole|single|double|triple|multiple|individual|separate|shared|common|public|private|official|unofficial|local|national|international|global|regional|central|southern|northern|eastern|western|original|classic|modern|traditional|typical|standard|regular|normal|special|unique|rare|popular|famous|iconic|beloved|favorite|favourite|popular)$/;

function objectPhrases(text) {
  const counts = new Map();
  let m;
  OBJECT_RE.lastIndex = 0;
  while ((m = OBJECT_RE.exec(String(text || '')))) {
    let words = m[1].toLowerCase().split(' ');
    const nounLength = words.length > 1 && /^(popcorn|trash)$/.test(words[words.length - 2]) ? 2 : 1;
    const noun = words.slice(-nounLength);
    const mods = words.slice(0, -nounLength);
    let keep = mods.length;
    while (keep > 0 && !WEAK_MODIFIER.test(mods[keep - 1]) && !STOP.has(mods[keep - 1]) && !/(ing|er|s|ward|wards|foot|feet)$/.test(mods[keep - 1])) keep -= 1;
    words = [...mods.slice(keep), ...noun];
    const phrase = words.join(' ');
    if (phrase.length < 4) continue;
    counts.set(phrase, (counts.get(phrase) || 0) + 1);
  }
  const entries = [...counts.entries()];
  return entries
    .filter(([p]) => p.includes(' ') || !entries.some(([q]) => q !== p && q.endsWith(` ${p}`)))
    .sort((a, b) => b[1] - a[1] || b[0].split(' ').length - a[0].split(' ').length || b[0].length - a[0].length)
    .map(([p]) => p);
}

function fallbackHeadline({ story = '', sources = [] } = {}) {
  const source = sources.find((s) => s?.title && !/^(buzz_board|evergreen_topic)$/.test(s.source_kind || '')
    && !(s.title.length > 90 && /\?\s*$/.test(s.title)));
  if (source) return fitHeadline(source.title);
  const opening = String(story || '').slice(0, 600);
  const names = namedPhrases(opening).filter((n) => !PARKS.some(([re]) => re.test(n) && n.split(' ').length <= 3));
  const objects = objectPhrases(opening);
  const name = names[0];
  const object = objects[0];
  if (name && object && !name.toLowerCase().includes(object.split(' ').pop())) {
    return fitHeadline(titleCase(`${name} ${object.split(' ').pop()}`));
  }
  if (name) return fitHeadline(name);
  if (object) return fitHeadline(titleCase(object));
  const park = locationFor(opening);
  return park === 'Disney World Resort' ? 'Disney World Update' : `${park} Update`;
}

function makeShot({ subject, location, lighting, prompt, place = '', passage = null, moment = '', story = '', facts = '' }) {
  const subj = clean(normalizeDestination(subject), 180).replace(/[.\s]+$/, '');
  const loc = clean(normalizeDestination(location || 'Disney World Resort'), 100).replace(/[.\s]+$/, '');
  const body = clean(normalizeDestination(prompt || ''), 420);
  const shot = {
    subject: subj,
    location: loc,
    lighting: normalizeLighting(lighting, `${subj} ${body}`),
    prompt: body || `A clear, realistic view of ${subj}.`,
  };
  const looks = venueLooks(`${loc} ${subj}`) || clean(normalizeDestination(place), 220).replace(/[.\s]+$/, '');
  if (looks) shot.place = looks;
  if (story) shot.story = story;
  if (facts) shot.facts = clean(facts, 220).replace(/[.\s]+$/, '');
  if (Number.isInteger(passage)) shot.passage = passage;
  if (moment) shot.moment = clean(moment, 240);
  return shot;
}

function differentCharacters(a, b) {
  const [left, right] = [charactersIn(a), charactersIn(b)];
  return left.length > 0 && right.length > 0 && !left.some((name) => right.includes(name));
}

/** The same subject in other words. Two figures of different characters are different subjects. */
function sameSubject(a, b, topic = '') {
  if (a.toLowerCase() === b.toLowerCase()) return true;
  if (differentCharacters(a, b)) return false;
  return overlap(subjectCore(a, topic), subjectCore(b, topic)) >= 0.75;
}

function distinctShots(shots) {
  const out = [];
  for (const shot of shots) {
    if (!shot?.subject || shot.subject.length < 3) continue;
    if (out.some((prior) => sameSubject(prior.subject, shot.subject, shot.story))) continue;
    out.push(shot);
    if (out.length >= MAX_SHOTS) break;
  }
  return out;
}

/** The main object of a story, taken from its article title. */
function storyTopic({ story = '', sources = [], headline = '', avoid = [] } = {}) {
  const people = [...avoid, ...likelyPeople(storyEvidence(story, sources))];
  const allowed = storyCharacters(story, sources);
  for (const source of [...sources, { title: headline }]) {
    const topic = titleTopic(source?.title, { people, summary: source?.summary, objectsIn: objectPhrases });
    const plain = withoutCharacterWord(topic);
    if (plain && plain.length <= 70 && !mentionsAvoided(plain, people, allowed) && !subjectProblem(plain) && !isAbstractTopic(plain)) return plain;
  }
  return '';
}

const PARK_LANDMARK = {
  'Magic Kingdom': 'Cinderella Castle',
  EPCOT: 'Spaceship Earth',
  "Disney's Hollywood Studios": 'The Hollywood Tower Hotel',
  "Disney's Animal Kingdom": 'the Tree of Life',
};

/**
 * Concrete pictures for kinds of stories whose own words give no clear subject.
 * Used only when the brief writer is unavailable.
 */
const SCULPTURE = /\b(sculptures?|carvings?|figurines?|statues?)\b/i;
const STORY_PICTURES = [
  {
    when: /\bafter hours\b/i,
    test: ({ title }) => /\bafter hours\b/i.test(title),
    shots: ({ parks, evidence }) => [
      ...(/\btron\b/i.test(evidence) ? [{ subject: 'TRON Lightcycle Run canopy glowing blue', location: 'Magic Kingdom', lighting: 'night' }] : []),
      ...parks.filter((park) => park !== 'Magic Kingdom' || !/\btron\b/i.test(evidence))
        .map((park) => ({ subject: `${PARK_LANDMARK[park]} lit up during Disney After Hours`, location: park, lighting: 'night' })),
      ...(/\bsnacks?\b/i.test(evidence) ? [{ subject: 'popcorn box, ice cream bar and bottled water, Disney After Hours snacks', lighting: 'night' }] : []),
    ],
  },
  {
    when: /\bmobile[- ]order/i,
    test: ({ title }) => /\bmobile[- ]order/i.test(title),
    shots: () => [
      { subject: 'paper takeout bags and covered drinks on a mobile order pickup counter', lighting: 'indoor' },
      { subject: 'takeout bag and covered drink on an outdoor resort hotel table, mobile order', lighting: 'daylight' },
    ],
  },
  {
    when: /\b(processional|choir)\b/i,
    test: ({ topic }) => /\b(processional|choir)\b/i.test(topic),
    shots: ({ topic, evidence }) => [
      { subject: `tiered choir risers and orchestra chairs on the stage for the ${topic}`, lighting: 'evening' },
      /\bgreet(?:s|ed|ing)?\b/i.test(evidence)
        ? { subject: `guests waiting in a greeting line beside holiday garlands after the ${topic}`, lighting: 'evening' }
        : { subject: `holiday wreaths and garlands along the walkway to the ${topic}`, lighting: 'evening' },
    ],
  },
  {
    when: /\bbook\b/i,
    test: ({ topic }) => /\bbook\b/i.test(topic),
    shots: ({ topic }) => [
      { subject: `stack of hardcover copies of the ${topic} on a shop table`, lighting: 'indoor' },
      { subject: `open pages of the ${topic} showing landscape sketches`, lighting: 'indoor' },
    ],
  },
  {
    when: SCULPTURE,
    test: ({ topic }) => SCULPTURE.test(topic),
    shots: ({ topic }) => [
      { subject: `several small ${topic.toLowerCase()} in a glass display case`, lighting: 'indoor' },
      { subject: `one small piece from the ${topic.toLowerCase()} on a gallery table, showing its grain and round base`, lighting: 'indoor' },
    ],
  },
  {
    when: /\b(display|exhibit|exhibition)\b/i,
    test: ({ topic }) => /\b(display|exhibit|exhibition)$/i.test(topic),
    shots: ({ topic, evidence }) => [
      { subject: `glass display cases inside the ${topic}`, lighting: 'indoor' },
      ...(/\bmodels?\b/i.test(evidence) ? [{ subject: `scale models in the ${topic}`, lighting: 'indoor' }] : []),
      { subject: `framed photographs on the gallery wall of the ${topic}`, lighting: 'indoor' },
    ],
  },
  {
    when: /\bclos(?:ed|ure|ing)\b/i,
    test: ({ topic }) => /\b(store|shop|restaurant|lounge|cafe|café)$/i.test(topic),
    shots: ({ topic }) => {
      const name = topic.replace(/ (store|shop)$/i, '');
      return [
        { subject: `closed ${name} storefront with shut glass doors and dark windows`, lighting: 'daylight' },
        /\b(store|shop)$/i.test(topic)
          ? { subject: `bare racks and empty shelves inside the closed ${name} shop`, lighting: 'indoor' }
          : { subject: `chairs stacked on tables inside the closed ${name}`, lighting: 'indoor' },
      ];
    },
  },
  {
    when: /\bparade\b/i,
    test: ({ topic }) => /\bparade\b/i.test(topic),
    shots: ({ topic }) => [
      { subject: `decorated float in the ${topic}`, lighting: 'daylight' },
      { subject: `Main Street buildings with garlands before the ${topic}`, location: 'Magic Kingdom', lighting: 'daylight' },
    ],
  },
  {
    when: /\bsafaris?\b/i,
    test: ({ title, summary, story }) => /\bsafaris?\b/i.test(`${title} ${summary}`) || /\b(nighttime|evening) safari\b/i.test(story),
    shots: () => [
      { subject: 'open-air truck on a savanna road at dusk, Kilimanjaro Safaris', location: "Disney's Animal Kingdom", lighting: 'evening' },
      { subject: 'lanterns at the queue entrance at night, Kilimanjaro Safaris', location: "Disney's Animal Kingdom", lighting: 'night' },
    ],
  },
  {
    when: /\bgingerbread\b/i,
    test: ({ title, summary }) => /\b(gingerbread|holiday displays?)\b/i.test(`${title} ${summary}`),
    shots: () => [
      { subject: 'large gingerbread house display in a resort hotel lobby', location: 'Disney World Resort', lighting: 'indoor' },
      { subject: 'tall holiday tree with ornaments at a resort hotel', location: 'Disney World Resort', lighting: 'indoor' },
    ],
  },
  {
    when: /\b(lightning lane|premier pass)\b/i,
    test: ({ title }) => /\b(lightning lane|premier pass)\b/i.test(title),
    shots: ({ parks }) => [
      { subject: 'Lightning Lane queue entrance beside a standby line', location: parks[0], lighting: 'daylight' },
      { subject: 'touch point posts with round glowing readers at a Lightning Lane entrance', location: parks[1] || parks[0], lighting: 'daylight' },
    ],
  },
  {
    when: /\bhours\b/i,
    test: ({ title }) => /\bhours\b/i.test(title) && !/\bafter hours\b/i.test(title),
    shots: ({ parks }) => parks.map((park) => ({ subject: `${PARK_LANDMARK[park]} at ${park} in the evening`, location: park, lighting: 'evening' })),
  },
  {
    when: /\btrash cans?\b/i,
    test: ({ topic }) => /\btrash cans?\b/i.test(topic),
    shots: () => [
      { subject: 'trash can with a pull-open door beside a park walkway', lighting: 'daylight' },
      { subject: 'row of trash cans with push-in flaps outside a park shop', lighting: 'daylight' },
    ],
  },
  {
    when: /\b(fastpass|free reservations?)\b/i,
    test: ({ title, summary }) => /\b(perks?|benefits?)\b/i.test(title) || /\b(fastpass|free reservations?)\b/i.test(summary),
    shots: ({ parks }) => [{ subject: 'reservation touch point post at a ride queue entrance', location: parks[0], lighting: 'daylight' }],
  },
  {
    when: /\bairport (?:transport|transportation|shuttle|bus)/i,
    test: ({ summary }) => /\bairport\b/i.test(summary),
    shots: () => [{ subject: 'airport transportation motor coach outside a resort hotel', location: 'Disney World Resort', lighting: 'daylight' }],
  },
];

/** Deterministic shots used when the brief writer is unavailable or returns too few. */
function fallbackShots({ story = '', sources = [], headline = '', avoid = [], topic: givenTopic = '', passages = [] } = {}) {
  const people = likelyPeople(storyEvidence(story, sources));
  const article = sources.map((s) => s.article || s.summary || '').join(' ');
  // An article mentions other places and shops in passing, so subjects come from the story and summary.
  const evidence = storyEvidence(story, withoutArticles(sources));
  const sourceText = sources.map((s) => `${s.title}. ${s.summary || ''}`).join('. ');
  const summaryText = sources.map((s) => s.summary || '').join(' ');
  const storyLocation = locationFor(story);
  const location = storyLocation !== 'Disney World Resort' ? storyLocation : locationFor(sourceText);
  const lighting = lightingFor(`${sourceText} ${String(story).slice(0, 500)}`);
  const blocked = [...avoid, ...people];
  const allowed = storyCharacters(story, sources);
  const topic = givenTopic || storyTopic({ story, sources, headline, avoid });
  const title = sources[0]?.title || headline || '';
  const candidates = [];
  const planned = new Set();
  const push = (subject, loc = location, options = {}) => {
    const cleaned = withoutCharacterWord(stripAvoided(subject, blocked, allowed));
    if (!cleaned || cleaned.length < 4 || mentionsAvoided(cleaned, blocked, allowed)) return;
    if (!isVenueName(cleaned) && !options.planned && PERSON_CUE.test(cleaned)) return;
    const full = withClearShape(options.planned ? cleaned : completeSubject(cleaned, topic, evidence), evidence);
    if (!full || subjectProblem(full)) return;
    const where = full.toLowerCase().includes(loc.toLowerCase()) ? '' : ` at ${loc}`;
    candidates.push(makeShot({
      subject: full,
      location: loc,
      lighting: options.lighting || (lightingFor(full) === 'indoor' ? 'indoor' : lighting),
      prompt: `A clear, realistic photograph of ${full}${where}.`,
      story: topic,
      facts: lookFromArticle(article, `${full} ${topic}`, (text) => !mentionsAvoided(text, blocked, allowed)
        && fitsShownCharacters(text, article, charactersIn(full))),
    }));
    if (options.planned) planned.add(candidates[candidates.length - 1]);
  };

  const isPark = (n) => PARKS.some(([re]) => re.test(n) && n.split(' ').length <= 3);
  const names = namedPhrases(normalizeDestination(`${summaryText}. ${story}`))
    .filter((n) => n.includes(' ') && n.split(' ').length <= 5 && !/^Disney['’]?s? (Resort|Hotel|Park)/i.test(n))
    .filter((n) => !isPark(n) && !/^(Disney )?World Resort$/i.test(n) && !mentionsAvoided(n, blocked, allowed) && (isVenueName(n) || !PERSON_CUE.test(n)))
    .filter((n) => PLACE_WORD.test(n.split(' ').pop()) || /^(Art of|World of)\b/.test(n));
  const parkWords = /\b(magic|animal|kingdom|hollywood|studios|epcot|springs|lightning|lane|character|characters|wars|star)\b/;
  const inSources = objectPhrases(sourceText.toLowerCase());
  // Things only the host mentions may be comparisons, so they count only when no article is attached.
  const spoken = sources.length ? [] : objectPhrases(String(story));
  const objects = [...new Set([...inSources, ...spoken])]
    .filter((o) => !mentionsAvoided(o, blocked, allowed) && !parkWords.test(o))
    .filter((o) => !/^(food|meal|menu|ride|rides|attraction|attractions|hotel|rooms?|shop|store|building|collection|sign|signage|labels?|model|models|tree|trees|lights|bar|pool|counter|entrance|track|construction|display|exhibit|transport|transportation|ears|bags?|hats?|shirts?|restaurant)$/.test(o));

  const sentences = String(story).split(/(?<=[.!?])\s+/);
  const contextOf = (phrase) => {
    const i = sentences.findIndex((sentence) => sentence.toLowerCase().includes(phrase.toLowerCase()));
    for (let k = i; k >= 0 && k > i - 4; k -= 1) {
      const near = locationFor(sentences[k]);
      if (near !== 'Disney World Resort') return near;
    }
    return location;
  };
  // A ride named in passing is not where everything else in the story happens.
  const venue = names.find((n) => (isVenueName(n) && !attractionsIn(n).length) || /\b(resort|hotel|inn|lodge|marketplace|mercantile|gallery|theatre|theater|pavilion|restaurant|cafe|café|lounge|museum|shop|store)\b/i.test(n) || /^Art of\b/.test(n));
  const isResort = (n) => /\b(resort|hotel|inn|lodge)\b/i.test(n);
  const placeOf = (n) => (isResort(n) ? n : location === 'Disney World Resort' ? n : `${n}, ${contextOf(n)}`);
  const setting = venue ? placeOf(venue) : location;

  const parks = PARKS.filter(([re, name]) => PARK_LANDMARK[name] && re.test(evidence))
    .map(([, name]) => name)
    .sort((a, b) => evidence.indexOf(a.replace("Disney's ", '')) - evidence.indexOf(b.replace("Disney's ", '')));
  for (const picture of STORY_PICTURES) {
    // The first kinds of story to give two pictures win, so a safari story never drifts to general park views.
    if (planned.size >= 2) break;
    const about = { topic, title, parks, evidence, story: String(story), summary: summaryText };
    if (!picture.when.test(evidence) || !picture.test(about)) continue;
    for (const shot of picture.shots(about)) push(shot.subject, shot.location || setting, { lighting: shot.lighting, planned: true });
  }
  if (objects[0] && venue && !venue.toLowerCase().includes(objects[0].split(' ').pop())) push(objects[0], placeOf(venue));
  else if (objects[0]) push(objects[0], contextOf(objects[0]));
  for (const object of objects.slice(1, 6)) push(object, venue && isResort(venue) ? venue : contextOf(object));
  const aboutStory = new Set(tokens(`${sourceText} ${topic}`));
  const visual = names.filter((n) => !sources.length || tokens(n).some((t) => aboutStory.has(t))).filter((n) => isVenueName(n) || !/\b(hours|presents|cruise|line|days?|weeks?|nights?|mountains?|tales|studios|airport|ride)$/i.test(n));
  for (const name of visual.slice(0, 2)) push(name, isResort(name) ? 'Disney World Resort' : contextOf(name));
  const abstractTopic = /\b(pass|passes|hours|orders?|prices?|tickets?|rules?|polic(?:y|ies)|dates?|perks?|benefits?|surge|report|guide)$/i;
  if (topic && candidates.length < 3 && !abstractTopic.test(topic)) push(topic, setting);
  if (!candidates.length) {
    for (const park of parks.length ? parks : ['Magic Kingdom']) {
      push(`${PARK_LANDMARK[park]} at ${park}`, park, { planned: true });
    }
  }
  const found = distinctShots(candidates);
  // A picture made for this kind of story beats a noun lifted from the article.
  const shots = found.filter((shot) => planned.has(shot)).length > 1 ? found.filter((shot) => planned.has(shot)) : found;
  if (shots.length < 3 && shots[0]) {
    const lead = shots[0];
    shots.push({ ...lead, subject: `wide view of ${lead.subject}`, prompt: `A wider view showing ${lead.subject} in its surroundings.` });
    if (shots.length < 3) shots.push({ ...lead, subject: `close detail of ${lead.subject}`, prompt: `A closer view of ${lead.subject}.` });
  }
  return assignPassages(shots, passages);
}

/** Give each part of the narration the shot that shares the most words with it. */
function assignPassages(shots, passages = []) {
  if (passages.length < 2) return shots;
  const said = passages.map((passage) => tokens(passage));
  const taken = new Set();
  const out = shots.map((shot) => ({ ...shot }));
  said.forEach((heard, passage) => {
    const bag = new Set(heard);
    let best = -1;
    let bestScore = 0;
    out.forEach((shot, i) => {
      if (taken.has(i)) return;
      const own = [...new Set(tokens(subjectCore(shot.subject, shot.story)))];
      const others = said.filter((_, k) => k !== passage);
      const score = own.reduce((sum, t) => sum + (bag.has(t) ? (others.some((o) => o.includes(t)) ? 1 : 2) : 0), 0) / Math.max(3, own.length);
      if (score > bestScore) { best = i; bestScore = score; }
    });
    if (best >= 0) { taken.add(best); out[best].passage = passage; }
  });
  return out;
}

/** Characters a shot asks for. `places` also counts names inside venues, which an image service may refuse too. */
function shotCharacters(shot, { places = false } = {}) {
  return charactersIn([shot?.subject, shot?.prompt, places ? `${shot?.location} ${shot?.place || ''}` : ''].join('. '), { venues: places });
}

const displayName = (name) => name.replace(/(^|[\s-])([a-z])/g, (_, gap, ch) => `${gap}${ch.toUpperCase()}`);

function shotPrompt(shot, { correction = '' } = {}) {
  const where = shot.subject.toLowerCase().includes(shot.location.toLowerCase()) ? '' : ` at ${shot.location}`;
  const lines = [`Subject: ${shot.subject}${where}.`];
  const shown = shotCharacters(shot);
  const named = shotCharacters(shot, { places: true });
  // A picture of something else in the story does not mention a character it does not show.
  const fits = (text) => charactersIn(text, { venues: true }).every((name) => named.includes(name));
  if (shot.story && fits(shot.story)) lines.push(`This photo illustrates a Disney World news story about: ${shot.story}.`);
  lines.push(shot.prompt);
  if (shot.facts && fits(shot.facts)) lines.push(`True details from the news article: ${shot.facts}.`);
  const closed = closedLook(shot.subject);
  if (closed) lines.push(closed);
  if (FIGURE.test(shot.subject)) lines.push(`Each piece is a whole finished work with a clear shape anyone could name${shown.length ? '' : ', such as an animal'}, not a rough block, a stump or an abstract form.`);
  lines.push(shown.length
    ? `The only characters shown are ${shown.map(displayName).join(' and ')}, in the form this subject describes, never with a real actor's face.`
    : 'Do not add costumes, or characters from any film or cartoon.');
  if (!mentionsEra(`${shot.subject} ${shot.prompt} ${shot.facts || ''}`)) lines.push('Everything looks present-day and in good condition, not antique or aged.');
  if (shot.place) lines.push(`What the real place looks like: ${shot.place}.`);
  lines.push(LIGHTING[shot.lighting] || LIGHTING.daylight);
  if (correction) lines.push(`Fix this from the previous attempt: ${clean(correction, 300)}`);
  lines.push(STILL_STYLE);
  return normalizeDestination(promptVenueNames(lines.join('\n')));
}

/** Every check must pass before a picture can be shown as ready. */
const REVIEW_CHECKS = {
  matches_story: 'The picture does not look like this story.',
  matches_passage: 'The picture does not show what the host is talking about in this part.',
  shows_subject: 'The required subject is missing, unclear or cut off.',
  right_place: 'The picture shows the wrong place or an invented building.',
  true_to_article: 'The picture does not fit the article, such as the wrong era or condition.',
  not_duplicate: 'The picture looks too much like another picture in this episode.',
  no_added_character: 'The picture adds a character this story never mentions.',
  finished_object: 'The product looks unfinished, shapeless or abstract.',
  no_invented_original: 'The picture makes up how a real place or product looks.',
  shows_service: 'Nothing in the picture shows the action or service this story is about.',
};

function reviewQuestion(shot, { headline = '', passage = '', siblings = [], others = [], direction = '', article = '', characters = [] } = {}) {
  const lines = [];
  if (headline) lines.push(`Story headline: ${clean(headline, 160)}`);
  if (passage) lines.push(`What the host says while this picture is on screen: "${clean(passage, 1800)}"`);
  if (article) lines.push(`From the news article behind this story: "${clean(article, 1800)}"`);
  lines.push(shot.anySubject
    ? `Required subject: any place or object from that passage that clearly represents "${shot.subject}"`
    : `Required subject: ${shot.subject}`);
  lines.push(`Location: ${shot.location}`);
  if (shot.place) lines.push(`What the real place looks like: ${shot.place}`);
  if (shot.lighting) lines.push(`Intended lighting: ${shot.lighting}`);
  if (shot.prompt) lines.push(`Shot description: ${shot.prompt}`);
  if (shot.moment) lines.push(`The words this picture is for: "${clean(shot.moment, 240)}"`);
  lines.push(characters.length
    ? `Characters this story mentions, which may be shown and never have to be: ${characters.map(displayName).join(', ')}`
    : 'This story mentions no character.');
  if (direction) lines.push(`The editor asked for: ${clean(direction, 500)}. Treat that as what the story needs here.`);
  if (siblings.length || others.length) {
    const named = (list) => (list.some(Boolean) ? ` (${list.filter(Boolean).join('; ')})` : '');
    lines.push('The first image is the one to review. The images after it are already used in this episode, in this order:');
    if (siblings.length) lines.push(`- ${siblings.length} for this same story${named(siblings)}`);
    if (others.length) lines.push(`- ${others.length} for other stories${named(others)}`);
  } else {
    lines.push('There is no other picture to compare, so not_duplicate is true and comparison is empty.');
  }
  lines.push('Does this image clearly and believably show the required subject in a plausible version of that location, and would a viewer hearing the passage see why this picture is on screen?');
  return lines.join('\n');
}

const STILL_REVIEW_INSTRUCTIONS = `You check AI-generated photographs before they appear in a Disney World news podcast video. The viewer sees the picture while the host speaks the passage.
First fill in "shows": name what the image actually shows, starting with its main object and how it is held, displayed or arranged. Include any park, land, building, vehicle, object, or film or cartoon character you recognize, and any clear sign of age or condition. Describe only what is visible. Do not assume it matches the request.
Then fill in "comparison": for each other image, its main object and arrangement, and whether the first image has the same ones.
Then judge each check against what you wrote.
- matches_story: a viewer reading the headline would accept this as a picture of that story. False when a word was read the wrong way, such as spaceships for a cruise ship story, or when it is generic scenery that could go with any story. False when the main object is a screen, schedule, sheet or sign that would only explain the story if its words could be read. A person ordering on a phone is fine when the food, counter or ride being ordered is clearly there too.
- matches_passage: it shows a thing, place or activity from the passage. When the passage has nothing visual, the story's main object is enough.
- shows_subject: the required subject is clearly visible and is the main thing in the picture, not a stand-in, a base, or a background detail. A product or artwork is shown as a whole finished item at a believable size. False when it is cropped by the frame or much larger than it could really be. A whole group of finished pieces is fine. A closed or empty place must look closed or empty at a glance. False when it is brightly lit, well stocked, or has shoppers. A dark shop with mostly bare tables and a few items left passes, even with some clothes on racks at the sides.
- right_place: false when it shows a different park, land, resort or attraction than the stated location, or when a prominent invented building stands in for a real named place. A regular visitor should not say "that place does not exist". Close framing with a plain or blurred background is true.
- true_to_article: false when the picture contradicts the article or passage about what kind of thing this is, its age, its material or its condition. History means the period the article describes. Aged paper, sepia photographs or old designs are wrong when the article describes something modern or gives no such age. True when the article says nothing about how the subject looks. Judge the main object: one older-looking drawing or photograph among modern pieces is fine, a whole display of them is not. Missing details, or an extra plausible object in the setting, are not contradictions.
- not_duplicate: all of these images appear in one video. Say false when a viewer would feel the same picture came back: the same activity or place with the same kinds of things. That stays a repeat when the furniture, container, decor, crowd, angle, light or background differs. A pickup counter with food bags repeats a pickup shelf with food bags. A choir on a stage repeats an orchestra on a stage. A hand holding a phone repeats any other hand holding a phone. Do not excuse a repeat by listing small differences. Different main objects are fine, even in the same venue, the same kind of case, or the same light. One piece beside a whole group of different pieces, or models in one case beside a whole exhibit wall, is different.
- no_added_character: true when no recognizable film or cartoon character is shown, or when each one shown is on the list of characters this story mentions. Also true for small incidental ones that belong to the place, such as a mouse-shaped snack, a ship's emblem, or goods far behind the subject. False only when an unlisted character is a main or clearly noticeable part of the picture.
- finished_object: when the story is about a finished product or artwork, each main piece has a clear, finished shape a viewer could name, such as an animal, a person, a helmet, a ship or a book. False when the main piece is a stump, a log, a rough block, or a twisted, flame-like or abstract form that could be anything, even when it is polished, on a pedestal, or shown in a group. Never false because the shape is not a Disney or Star Wars character: a carved bird or fox passes. True when no product is the main thing, or when the article calls the work abstract.
- no_invented_original: does the picture make up the look of one particular real thing? When the main object is the outside of a named real building or ride, describe its shape in "shows", then compare it with what you know of the real one. False when its shape, roof or main structure differs, or when you are not sure what the real one looks like. False also when a product carries a made-up title, author, name or logo. True for a landmark drawn right, for buildings that are only background, and for an ordinary stand-in with no name on it: a book with an untitled cover, a carving, a ship model, an exhibit case, a shop interior, a closed shop, a food counter, a stage or a walkway.
- shows_service: some stories are about doing something, such as ordering food ahead, booking or getting a ride somewhere, and not about an object, a place or an event. Then something in the picture must show it. For food orders that is bags waiting or being carried, a pickup shelf, or a phone in use at the place. A counter, dining room or lobby that looks the same on any other day is false, and so are plates of food alone. True when the story is about an object, a place, an event, an opening or a closing.
This is an editorial illustration. Small differences in architecture, layout, camera angle, background placement and secondary details are fine. Daylight, evening, night and indoor scenes are all valid when they do not contradict the passage.
Disney and Star Wars characters on the list are allowed, as the main subject too. Never reject a picture for showing one. Never reject a picture for not showing one either: a product or carving may be a generic finished piece of the same type, material and finish, even when the article or required subject names characters. That is not a contradiction or a missing subject. Do not ask for a character in the correction.
Unusual is not impossible. Ordinary features of real things are never faults: the rounded bulb that sticks out below a ship's bow, a hull painted a different color below the waterline, display stands and wires, reflections in glass, safety rails, exposed beams, stage rigging. Reject for geometry only when you can name what could not physically exist, and do not guess that a real part is a mistake.
A blank sheet of paper or a blank sign is not readable text. Tiny marks that belong to the real thing are always fine: an emblem on a ship's funnel or bow, a mouse-shaped snack, small cards or labels nobody can read. Do not list them as issues. Reject marks only when a brand name or words can be read on something in the foreground, or a logo is large.
Also reject clearly visible problems:
- cartoon, illustration, or visibly synthetic rendering
- a strong unnatural color cast that does not fit the lighting
- malformed people, merged or floating objects, or impossible geometry
- a posed or identifiable real person as the central subject
- readable words or brand names in the foreground, captions, large logos, or watermarks
- a blank or broken image
On acceptance every check is true, with no issues and an empty correction.
On rejection list the visible problem and the minimum correction needed. Never ask for readable text, times, prices or a character in the correction.`;

const BRIEF_SYSTEM = `You plan photorealistic still images for one story in a Disney World news podcast video.
Return strict JSON only:
{"headline":"finished menu headline","description":"max 5 words, under 32 characters","topic":"the story's main object in 2 to 6 words","avoid":["names of real people in the story"],"shots":[{"passage":0,"moment":"exact words copied from that passage","subject":"one concrete visible thing","location":"the real park, resort, or venue","lighting":"daylight|evening|night|indoor","prompt":"one or two sentences describing the photograph","place":"what the real place looks like","facts":"exact words copied from the article"}]}

headline: a complete, readable news headline of 3 to 8 words, at most 56 characters, in title case. It must describe what the host says in these passages, not another article. Never a fragment of the host's speech.
description: a short finished phrase adding one detail, or an empty string.
topic: the concrete thing the story is about, such as "Disney Cruise Line display" or "redwood carvings".
avoid: every real person named in the story, and nothing else. Never list a venue, ride, restaurant, store, brand, ship, island, film or character.
shots: write 6 distinct shots, best first, with at least 2 for each numbered passage. "passage" is the number of the passage the shot belongs to. Each shot shows something the host talks about in that passage.
moment: copy, word for word, the short part of that passage the shot shows. Use a different moment for every shot. A passage about what happened before or after an event needs that, not the event again.
Rules for every shot:
- The subject must make sense to someone who has not heard the story. Name the object and what kind it is: "white ocean cruise ship scale models in a glass case", never "ships", "models", "attractions", or "display".
- Pick what a viewer would recognize as this story. Avoid scenery that could go with any Disney story, raw materials, bases, and background details.
- Products and artworks are finished and have a shape a viewer can name. A carving that is not a character is an animal or another clear figure, never abstract, twisted, or a stump.
- Show whole things at their real size. Never ask for an extreme close-up, a texture, or part of an object.
- "story_characters" lists the Disney and Star Wars characters this story mentions. When the story is about one, or about a product showing one, name it plainly, such as "painted Mickey Mouse redwood sculpture on a gallery pedestal". Never use a character that is not on the list, never write "characters" without a name, and never describe one instead of naming it. Show it as the product, costume or decoration in the story, never as the actor who plays it.
- When the story has characters, at least one shot for each passage must show none, such as the shop, the material, the venue or another product from the story. Never replace a product with the raw material it is made from in the other shots.
- A person in the news: show the stage, set, book, or place that made the news. Never name or depict a real person or celebrity.
- App, price, date, or policy news: show the real place or object it affects, such as a pickup counter with bags of food. A phone, screen, schedule or calendar cannot tell the story because its words may not be readable. Use one only when nothing else in the story can be photographed, and never twice.
- When the story is about an action or service, such as mobile ordering, every shot must show something of it, not only the place where it happens: paper food bags on the counter, a pickup shelf, or a takeout bag on a table by the pool. One shot may show a phone in a hand in front of the food counter, unless a phone is already in same_story_pictures or other_pictures.
- Never ask for something only words can show: no times, dates, prices, titles, or labels. Food and products are plain and unbranded, with ordinary shapes.
- Closed, closing or empty places: describe what makes that visible, such as lights off, doors shut, bare racks and shelves, and one blank paper notice on the door.
- facts: copy one short phrase, word for word, from the article text that says how this subject really looks: its era, kind, material, color, or condition. Leave out names, prices, times and signs. Use an empty string when the article does not say.
- History and products: use the era and look the article gives. Never add an age such as vintage, antique, archival, or a decade that the story does not state. A company's first products are only as old as the company.
- Do not make the outside or the entrance of a lesser-known building or ride the subject, because it will be drawn wrong. Prefer objects, interiors, and views with a clear main object. Whole buildings are fine only for famous landmarks.
- Never state a building's shape, color, material or style, such as circular, domed or silver, unless the article gives it. This applies to subject, prompt and place.
- A particular book, artwork or product has a real design you have not seen. Never describe or invent its cover, title or pattern beyond what the article says.
- Two shots for the same story must not look alike. Show a different object, place or moment, not the same activity from another angle or with other furniture. A pickup counter and a pickup shelf are the same picture. So are a choir and an orchestra on one stage.
- "same_story_pictures" are already in the video for this story, and "other_pictures" for the rest of the episode. Do not repeat their main object, activity or arrangement.
- Never include any name listed in avoid.
- Use only subjects supported by the story. Do not substitute an unrelated landmark, and do not use things the host mentions only as a comparison.
- Keep the real location name, including venues named after people, such as "Walt Disney Presents". Write "Disney World Resort" instead of "Walt Disney World".
- place: one short factual sentence about what is found inside or around the real place, or an empty string if you are not sure. Do not describe a building's outside.
- Choose the lighting that fits the story and the place.
- Do not quote the narration. Do not ask for readable text, logos, or crowds.`;

function parseJson(raw) {
  const text = String(raw || '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Brief writer returned no JSON');
  return JSON.parse(text.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1'));
}

const spokenText = (text) => String(text || '').toLowerCase().replace(/[’‘']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Which passage a shot belongs to. The words it quotes decide, whatever number the writer gave. */
function placeInNarration(raw, passages = []) {
  const quote = spokenText(raw.moment);
  const given = Number.isInteger(raw.passage) && raw.passage >= 0 && raw.passage < passages.length ? raw.passage : null;
  if (quote.split(' ').length < 3) return { passage: given, moment: '' };
  const said = passages.map((text) => spokenText(text).includes(quote));
  if (given !== null && said[given]) return { passage: given, moment: raw.moment };
  const found = said.indexOf(true);
  return found >= 0 ? { passage: found, moment: raw.moment } : { passage: given, moment: '' };
}

/** Check one written shot. Returns the shot, or the reason it cannot be used. */
function checkShot(raw, { evidence, avoid, topic = '', passages = [], article = '', title = '', directed = false }) {
  if (!raw || typeof raw !== 'object') return { reason: 'was empty' };
  const written = clean(raw.subject, 140);
  if (written.length < 3) return { reason: 'was empty' };
  // The writer may forget to list someone, so names found in the story are removed here too.
  const people = likelyPeople(evidence);
  const allowed = charactersIn(evidence);
  const personOrStranger = 'names a real person, or a character this story does not mention';
  if (people.some((name) => written.includes(name))) {
    const rest = stripAvoided(written, people, allowed);
    if (!meaningfulTokens(rest).length) return { subject: written, reason: personOrStranger };
    raw = { ...raw, subject: rest };
  }
  const tidy = (text) => {
    const kept = withoutInventedLook(withoutInventedEra(withoutCharacterWord(text), evidence), evidence);
    return directed ? kept : withoutTightCrop(/\babstract\b/i.test(evidence) ? kept : kept.replace(/\babstract(?:-looking)?,?\s+/gi, ''));
  };
  raw = {
    ...raw,
    subject: tidy(raw.subject),
    prompt: withoutTextRequests(tidy(stripAvoided(raw.prompt, people, allowed))),
  };
  if (/\bcharacters\b/i.test(raw.subject) && !charactersIn(raw.subject).length) return { subject: written, reason: 'says characters without naming one from the story' };
  raw = { ...raw, location: stripAvoided(raw.location, people, allowed), place: knownLook(stripAvoided(raw.place, people, allowed), evidence) };
  if (mentionsAvoided(`${written} ${raw.location || ''} ${raw.prompt || ''} ${raw.place || ''}`, avoid, allowed)) {
    return { subject: written, reason: personOrStranger };
  }
  if (!directed && isAboutOrdering(`${topic}. ${title}`) && !showsOrder(raw.subject)) {
    if (closedLook(raw.subject)) return { subject: written, reason: 'shows a closed place, not the ordering this story is about' };
    raw = {
      ...raw,
      subject: `${clean(raw.subject, 100)} with paper food bags`,
      prompt: `${raw.prompt} Plain paper food bags for collected orders are clearly visible in front.`,
    };
  }
  const complete = completeSubject(clean(raw.subject, 140), topic, evidence);
  const subject = directed || charactersIn(raw.prompt).length ? complete : withClearShape(complete, evidence);
  if (!subject) return { subject: written, reason: subjectProblem(written, evidence) || 'is too vague' };
  if (!isGrounded(`${subject} ${raw.location || ''} ${raw.prompt || ''}`, evidence)) {
    return { subject: written, reason: 'is not something this story talks about' };
  }
  const { passage, moment } = placeInNarration(raw, passages);
  const names = [...avoid, ...people];
  const shown = charactersIn(`${subject}. ${raw.prompt || ''}`);
  const usable = (text) => !mentionsAvoided(text, [...names, ...names.map((name) => name.split(' ').pop()).filter((last) => last.length >= 5)], allowed)
    && fitsShownCharacters(text, article, shown);
  const facts = quotedFact(raw.facts, article, usable) || lookFromArticle(article, `${subject} ${topic}`, usable);
  return { shot: makeShot({ ...raw, subject, passage, moment, story: topic, facts }) };
}

function validHeadline(value, evidence, spoken = '') {
  const text = fitHeadline(value, 64);
  const words = text.split(' ').filter(Boolean);
  if (words.length < 2 || words.length > 10) return '';
  if (/^(so|okay|ok|well|now|let'?s|i|we|and|but)\b/i.test(text)) return '';
  if (!isGrounded(text, evidence)) return '';
  // A headline may not promise something the host never says in this part of the show.
  if (spoken) {
    const said = new Set(tokens(spoken));
    const claimed = tokens(text);
    if (claimed.some((t) => /^\d{4}$/.test(t) && !said.has(t))) return '';
    if (claimed.length && claimed.filter((t) => said.has(t)).length / claimed.length < 0.4) return '';
  }
  return text;
}

function validDescription(value, headline) {
  const text = clean(value, 60).replace(/[.]+$/, '');
  if (!text || text.length > 32 || text.split(' ').length > 5) return '';
  if (/^disney[ -]world[ -]news$/i.test(text) || text.toLowerCase() === String(headline).toLowerCase()) return '';
  return text;
}

const str = { type: 'string' };
const BRIEF_SCHEMA = {
  name: 'podcast_still_brief',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['headline', 'description', 'topic', 'avoid', 'shots'],
    properties: {
      headline: str,
      description: str,
      topic: str,
      avoid: { type: 'array', items: str },
      shots: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['passage', 'moment', 'subject', 'location', 'lighting', 'prompt', 'place', 'facts'],
          properties: {
            passage: { type: 'integer' },
            moment: str,
            subject: str,
            location: str,
            lighting: { type: 'string', enum: Object.keys(LIGHTING) },
            prompt: str,
            place: str,
            facts: str,
          },
        },
      },
    },
  },
};

async function askWriter(aiText, system, payload, maxTokens = 2400) {
  if (typeof aiText.generateStructuredText === 'function') {
    return aiText.generateStructuredText(system, JSON.stringify(payload), BRIEF_SCHEMA, maxTokens);
  }
  const raw = await aiText.generateText(system, JSON.stringify(payload), maxTokens);
  return parseJson(raw);
}

/** Keep only names a picture may not show. Characters are settled by the story, and places, brands and films are not people. */
function cleanAvoid(names, evidence = '') {
  const people = likelyPeople(evidence);
  return [...new Set(names.map((n) => clean(n, 80)))]
    .filter((n) => n.length >= 3 && !charactersIn(n).length && !isPlaceOrBrand(n, evidence, people) && !PARKS.some(([re]) => re.test(n)) && !/^disney/i.test(n))
    .slice(0, 20);
}

function numbered(passages) {
  return passages.map((text, passage) => ({ passage, text: clean(text, 3500) }));
}

const articleOf = (sources = []) => sources.map((s) => s.article || s.summary || '').filter(Boolean).join(' ');
const seenAs = (p) => clean(p.shows ? p.shows.split(/(?<=[.!?])\s/)[0] : p.subject, 160);

function picturesFor(used = []) {
  const [same, other] = [used.filter((p) => p.sameStory), used.filter((p) => !p.sameStory)].map((list) => list.map(seenAs).filter(Boolean));
  return { ...(same.length ? { same_story_pictures: same } : {}), ...(other.length ? { other_pictures: other } : {}) };
}

const charactersFor = (evidence) => ({ story_characters: charactersIn(evidence).map(displayName) });

/**
 * Parts of the narration still without a good picture: nothing written for them, only a
 * readable screen, or only another view of what an earlier part or a kept picture shows.
 */
function missingPassages(shots, passages, used = []) {
  if (passages.length < 2 || !shots.some((shot) => Number.isInteger(shot.passage))) return [];
  const taken = [...used];
  return passages.map((_, i) => i).filter((i) => {
    const best = shots.filter((shot) => shot.passage === i)
      .map((shot) => ({ shot, cost: shotCost(shot, { used: taken }) })).sort((a, b) => a.cost - b.cost)[0];
    if (!best || best.cost >= 1) return true;
    taken.push({ subject: best.shot.subject, sameStory: true });
    return false;
  });
}

/** Build one story brief. Falls back to deterministic shots if the writer fails. */
async function writeStoryBrief({ aiText, story, sources = [], storyKey = '', episodeTitle = '', passages = [], used = [] }) {
  const evidence = storyEvidence(story, sources);
  const allowed = charactersIn(evidence);
  const parts = passages.length ? passages : [String(story || '')];
  let parsed = null;
  let avoid = [];
  let topic = '';
  let written = [];
  let dropped = [];
  if (aiText?.generateText) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const missing = missingPassages(written, parts, used);
      if (written.filter((shot) => !dependsOnText(shot.subject) || isOnlyPhone(shot, used)).length >= 2 && !missing.length) break;
      try {
        const next = await askWriter(aiText, BRIEF_SYSTEM, {
          episode: episodeTitle,
          sources,
          passages: numbered(parts),
          ...charactersFor(evidence),
          ...picturesFor(used),
          ...(attempt > 1 && dropped.length ? { rejected_shots: dropped, note: 'Those shots could not be used. Write replacements that fix each reason.' } : {}),
          ...(attempt > 1 && missing.length ? {
            needs_shots_for_passages: missing,
            already_written: written.map((shot) => shot.subject),
            needs: 'These passages have no shot yet that shows something new. Write shots of a different object, place or moment from those passages. Do not show the activity or scene of already_written or same_story_pictures again, and no phone, screen or schedule.',
          } : {}),
        });
        if (!Array.isArray(next?.shots)) throw new Error('Brief writer returned no shots');
        avoid = cleanAvoid([...avoid, ...(Array.isArray(next.avoid) ? next.avoid : [])], evidence);
        const named = withoutCharacterWord(clean(next.topic, 70));
        if (!topic && named && !mentionsAvoided(named, avoid, allowed) && !subjectProblem(named, evidence) && !isAbstractTopic(named)) topic = named;
        if (!topic) topic = storyTopic({ story, sources, headline: next.headline, avoid });
        const checked = next.shots.map((shot) => checkShot(shot, { evidence, avoid, topic, passages: parts, article: articleOf(sources), title: sources[0]?.title }));
        dropped = [...dropped, ...checked.filter((row) => !row.shot && row.subject).map(({ subject, reason }) => ({ subject, reason }))].slice(-8);
        written = distinctShots([...written, ...checked.map((row) => row.shot)])
          .filter((shot) => !mentionsAvoided(`${shot.subject} ${shot.location} ${shot.prompt}`, avoid, allowed));
        if (!parsed || !validHeadline(parsed.headline, evidence, story)) parsed = next;
      } catch (err) {
        console.warn(`[podcasts] Still brief writer attempt ${attempt} failed: ${err.message}`);
      }
    }
    if (dropped.length) {
      console.warn(`[podcasts] Still brief dropped shots for ${storyKey || 'story'}: ${dropped.map((d) => `"${d.subject}" ${d.reason}`).join('; ')}`);
    }
  }
  const headline = validHeadline(parsed?.headline, evidence, story) || fallbackHeadline({ story, sources });
  topic = topic || storyTopic({ story, sources, headline, avoid });
  let shots = written;
  if (shots.length < 3 || missingPassages(shots, parts, used).length) {
    const backup = fallbackShots({ story, sources, headline, avoid, topic, passages: parts });
    const gaps = missingPassages(shots, parts, used);
    const wanted = shots.length ? [...backup.filter((shot) => gaps.includes(shot.passage)), ...backup.filter((shot) => !gaps.includes(shot.passage))] : backup;
    shots = distinctShots([...shots, ...wanted]);
  }
  return {
    version: BRIEF_VERSION,
    story_key: storyKey,
    source_title: sources[0]?.title || '',
    headline,
    description: validDescription(parsed?.description, headline),
    topic,
    avoid,
    characters: allowed,
    shots,
    dropped,
    origin: written.length ? 'writer' : 'fallback',
  };
}

/** More distinct subjects from the same story after earlier ones failed. */
async function writeAlternateShots({ aiText, brief, story, sources = [], tried = [], blocked = [], refusedNames = [], withoutCharacters = false, passage = '', at = null, used = [] }) {
  const evidence = storyEvidence(story, sources);
  const topic = brief?.topic || storyTopic({ story, sources, headline: brief?.headline });
  const left = withoutCharacters ? [] : charactersIn(evidence).filter((name) => !refusedNames.includes(name));
  let avoid = brief?.avoid || [];
  let shots = [];
  if (aiText?.generateText) {
    try {
      const parsed = await askWriter(aiText, `${BRIEF_SYSTEM}
The subjects in "tried" could not be used. Write 3 new shots of different subjects from this same story, all for passage 0.
Prefer a simple physical object, product, or interior connected to the story. Do not repeat or rephrase a tried subject. The image service refused the ones in "refused". Do not reword or describe a refused subject again. Choose a different thing from the story: another object, the shop, the venue, or a moment around it.${refusedNames.length ? `\nIt refused ${refusedNames.map(displayName).join(' and ')}. No shot may name, show, describe or hint at ${refusedNames.length > 1 ? 'them' : 'that character'}. ${left.length ? 'Other characters in "story_characters" may still be used by name, and at least one shot must show no character.' : 'No shot may show any character.'}` : ''}`, {
        tried,
        ...(blocked.length ? { refused: blocked } : {}),
        ...picturesFor(used),
        story_characters: left.map(displayName),
        avoid,
        sources,
        passages: numbered([passage || story]),
      }, 1400);
      avoid = cleanAvoid([...avoid, ...(Array.isArray(parsed.avoid) ? parsed.avoid : [])], evidence);
      shots = (Array.isArray(parsed.shots) ? parsed.shots : [])
        .map((shot) => checkShot(shot, { evidence, avoid, topic, passages: [passage || story], article: articleOf(sources), title: sources[0]?.title }).shot)
        .filter((shot) => shot && (!dependsOnText(shot.subject) || isOnlyPhone(shot, used)))
        // These were written for this card's own part of the narration.
        .map(({ passage: _only, ...shot }) => (Number.isInteger(at) ? { ...shot, passage: at } : shot));
    } catch (err) {
      console.warn(`[podcasts] Alternate still brief failed: ${err.message}`);
    }
  }
  const backup = fallbackShots({ story, sources, headline: brief?.headline, avoid, topic });
  const heard = new Set(tokens(passage));
  const fits = (shot) => tokens(subjectCore(shot.subject, topic)).filter((t) => heard.has(t)).length;
  const pool = [...shots, ...backup.sort((a, b) => fits(b) - fits(a)).map(({ passage: _planned, ...shot }) => shot)]
    .filter((shot) => !withoutCharacters || !shotCharacters(shot).length);
  return distinctShots(pool.filter((shot) => !tried.some((t) => sameSubject(t, shot.subject, topic))));
}

/** Finished animals for a story about carvings, for when a character could not be shown. */
function animalCarvings({ brief, sources = [] }) {
  const about = `${brief?.topic || ''}. ${sources[0]?.title || ''}`;
  if (!SCULPTURE.test(about) || !/\bcarv\w*|\b(?:red)?wood(?:en)?\b/i.test(about)) return [];
  const wood = /\bredwood\b/i.test(about) ? 'redwood' : 'wood';
  const lead = brief?.shots?.[0] || {};
  return [
    `finished hand-carved ${wood} owl, fox and turtle sculptures in a glass display case`,
    `one finished hand-carved ${wood} bear sculpture on a gallery pedestal`,
    `painted hand-carved ${wood} rabbit and heron sculptures on a shop table`,
  ].map((subject) => makeShot({
    subject,
    location: lead.location,
    lighting: 'indoor',
    prompt: `A clear, realistic photograph of ${subject}. Each animal is easy to recognize, smoothly finished, and stands on a small plain black base.`,
    place: lead.place || '',
    story: brief?.topic || '',
  }));
}

/** Shots for an admin direction. The direction leads. */
async function writeDirectedShots({ aiText, direction, brief, story, sources = [], passage = '' }) {
  const note = clean(direction, 500);
  const evidence = `${note} ${storyEvidence(story, sources)}`;
  const topic = brief?.topic || '';
  const asked = charactersIn(note);
  /** The first picture must be what was typed, with every character it names. */
  const follows = (shot) => asked.every((name) => shotCharacters(shot).includes(name))
    && overlap(note, `${shot.subject} ${shot.prompt} ${shot.location}`) >= 0.34;
  let shots = [];
  let avoid = [...(brief?.avoid || []), ...likelyPeople(note)];
  if (aiText?.generateText) {
    try {
      const parsed = await askWriter(aiText, `${BRIEF_SYSTEM}
The editor gave a direction. The first shot must follow that direction closely. The next two shots are different views of what the direction asks for. Use passage 0.`, {
        direction: note,
        ...charactersFor(evidence),
        avoid,
        sources,
        passages: numbered([passage || story]),
      }, 1400);
      avoid = cleanAvoid([...avoid, ...(Array.isArray(parsed.avoid) ? parsed.avoid : [])], evidence);
      shots = (Array.isArray(parsed.shots) ? parsed.shots : [])
        .map((shot) => checkShot(shot, { evidence, avoid, topic, article: articleOf(sources), directed: true }).shot)
        .filter(Boolean);
    } catch (err) {
      console.warn(`[podcasts] Directed still brief failed: ${err.message}`);
    }
  }
  // A name the writer left out may be a real person, so it is not put back.
  const dropped = shots.length ? possiblePeople(note).filter((name) => !`${shots[0].subject} ${shots[0].prompt} ${shots[0].location}`.includes(name)) : [];
  const leftOut = dropped.length > 0 || mentionsAvoided(note, avoid, asked);
  if (!shots.length || (!follows(shots[0]) && !dropped.length)) {
    const subject = stripAvoided(note, avoid, charactersIn(evidence));
    if (subject.length >= 3) {
      const where = locationFor(note);
      const short = subject.slice(0, 140);
      shots = [makeShot({
        subject: completeSubject(short, topic, evidence) || short,
        location: where !== 'Disney World Resort' ? where : brief?.shots?.[0]?.location || locationFor(story),
        lighting: lightingFor(note),
        prompt: subject,
        story: topic,
      }), ...shots];
    }
  }
  return shots.slice(0, 3).map((shot) => ({ ...shot, direction: note, ...(leftOut ? { leftOut } : {}) }));
}

/** A correction may not bring in a person, readable words, or a character the shot did not ask for. */
function safeCorrection(correction, avoid = [], shown = []) {
  const text = withoutTextRequests(clean(normalizeDestination(correction), 300)).split(/(?<=[.!?;])\s+/)
    .filter((part) => shown.length || !/\bcharacters?\b/i.test(part)).join(' ');
  return text && !mentionsAvoided(text, avoid, shown) ? text : '';
}

/**
 * Plain views of where a story happens. They name no person, product or character, so they
 * are what is left when an image service refuses everything else.
 */
const SETTINGS = {
  'Magic Kingdom': 'Main Street buildings with awnings at Magic Kingdom',
  EPCOT: 'Spaceship Earth above the entrance plaza at EPCOT',
  "Disney's Hollywood Studios": 'The Hollywood Tower Hotel above palm trees at Hollywood Studios',
  "Disney's Animal Kingdom": 'the Tree of Life above the lagoon at Animal Kingdom',
  'Disney Springs': 'waterfront promenade lined with shops at Disney Springs',
};

function settingShots({ brief, story, sources = [] }) {
  const evidence = storyEvidence(story, withoutArticles(sources));
  const lighting = lightingFor(String(story).slice(0, 500));
  const places = PARKS.filter(([re, name]) => SETTINGS[name] && re.test(evidence)).map(([, name]) => name)
    .sort((a, b) => Number(b === locationFor(evidence)) - Number(a === locationFor(evidence)));
  const venues = namedPhrases(normalizeDestination(evidence)).filter((n) => /\b(?:indoor|inside)\b/.test(venueLooks(n)) && !charactersIn(n, { venues: true }).length);
  return [
    ...venues.slice(0, 1).map((name) => ({ subject: `wide interior view of ${name}`, location: places[0] || 'Disney World Resort', lighting: 'indoor' })),
    ...places.map((name) => ({ subject: SETTINGS[name], location: name, lighting: lighting === 'indoor' ? 'daylight' : lighting })),
    ...(isAboutOrdering(`${brief?.topic || ''}. ${sources[0]?.title || ''}`) ? [
      { subject: 'takeout bag and covered drink on a poolside table at a Disney resort hotel', location: 'Disney World Resort', lighting: 'daylight' },
      { subject: 'paper food bag and wrapped sandwich on a bench beside a resort hotel garden', location: 'Disney World Resort', lighting: 'daylight' },
    ] : []),
    { subject: 'palm-lined entrance drive of a Disney resort hotel', location: 'Disney World Resort', lighting: 'daylight' },
    { subject: 'monorail train passing over landscaped gardens', location: 'Disney World Resort', lighting: 'daylight' },
  ].map((shot) => makeShot({ ...shot, prompt: `A clear, realistic photograph of ${shot.subject}.`, story: brief?.topic || '' }));
}

/**
 * Order shots for one still. Shots planned for this part of the narration lead,
 * then shots that fit anywhere, then shots planned for another part. Within that,
 * new layouts lead, and repeats and screens wait until nothing better is left.
 */
function shotsForStill(brief, index, { skip = [], used = [], blocked = [] } = {}) {
  const shots = brief?.shots || [];
  if (!shots.length) return [];
  const at = Math.max(0, Number(index) || 0);
  const planned = shots.some((shot) => Number.isInteger(shot.passage));
  const start = planned ? 0 : at % shots.length;
  const skipped = new Set(skip.map((s) => String(s).toLowerCase()));
  return arrangeShots([...shots.slice(start), ...shots.slice(0, start)], { index: planned ? at : null, used, blocked })
    .filter((s) => !skipped.has(s.subject.toLowerCase()));
}

/** How poor a choice a shot is. From 1 up, a new subject is worth asking for. */
function shotCost(shot, { used = [], blocked = [] } = {}) {
  const repeat = repeatLevel(shot, used);
  return (repeat === 2 ? 2.5 : repeat * 0.3)
    + (dependsOnText(shot.subject) ? (isOnlyPhone(shot, used) ? 0.4 : 1.6) : 0)
    + (isUnknownBuilding(shot.subject) ? 1.2 : 0)
    + (isDetail(shot.subject) ? 0.5 : 0)
    + Math.max(0, ...blocked.map((subject) => (differentCharacters(shot.subject, subject) ? 0 : overlap(shot.subject, subject)))) * 0.6;
}

function arrangeShots(shots, { index = null, used = [], blocked = [] } = {}) {
  const part = (shot) => (index === null || shot.passage === index ? 0 : Number.isInteger(shot.passage) ? 2 : 1);
  return shots
    .map((shot, i) => ({ shot, i, cost: part(shot) + shotCost(shot, { used, blocked }) }))
    .sort((a, b) => a.cost - b.cost || a.i - b.i)
    .map((row) => row.shot);
}

/** The same whole object with nothing around it that could be drawn wrong. */
function safeShot(shot) {
  if (!shot?.subject || /^simple view of /i.test(shot.subject)) return null;
  return {
    ...shot,
    subject: `simple view of ${shot.subject}`,
    prompt: `A simple, straight-on view of ${shot.subject}. The whole object fits inside the frame with space around it. The background is plain, soft and out of focus, with no buildings or signs.`,
    place: '',
  };
}

/** What an existing picture must show when it is checked without a planned subject. */
function recheckShot(brief, index) {
  const lead = shotsForStill(brief, index)[0] || {};
  return {
    subject: brief?.topic || brief?.headline || lead.subject || '',
    location: lead.location || 'Disney World Resort',
    lighting: '',
    prompt: '',
    story: brief?.topic || '',
    anySubject: true,
  };
}

module.exports = {
  BRIEF_VERSION,
  LIGHTING,
  REVIEW_CHECKS,
  REVIEW_VERSION,
  STILL_REVIEW_INSTRUCTIONS,
  STILL_SIZE,
  STILL_STYLE,
  animalCarvings,
  arrangeShots,
  distinctShots,
  fallbackHeadline,
  fallbackShots,
  fitHeadline,
  isGrounded,
  lightingFor,
  mentionsAvoided,
  overlap,
  recheckShot,
  reviewQuestion,
  safeShot,
  shotCost,
  safeCorrection,
  sameSubject,
  settingShots,
  shotCharacters,
  shotPrompt,
  shotsForStill,
  storyCharacters,
  storyTopic,
  subjectCore,
  validDescription,
  validHeadline,
  writeAlternateShots,
  writeDirectedShots,
  writeStoryBrief,
};
