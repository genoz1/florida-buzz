'use strict';

/**
 * Visual briefs for podcast YouTube stills.
 * One brief per story holds a menu headline and several distinct, concrete
 * shots. Generation and review both read the same shot.
 */

const BRIEF_VERSION = 1;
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
  'Wide 16:9 composition with the subject clearly visible and centered, with room around the edges.',
  'Show only this one subject in its own real setting. Do not combine different locations.',
  'Any visitors are small, anonymous, and in the background. No posed people, crowds, costumes, or characters.',
  'No captions, readable signs, logos, watermarks, or borders.',
].join(' ');

const STOP = new Set((
  'a an and are as at be been but by for from had has have he her his i in into is it its me my of on or our she so '
  + 'that the their them then there these they this those to too up us was we were what when where which who will with '
  + 'would you your about after again all also any because before being both can could did do does doing down during '
  + 'each few further here how if just more most no nor not now off once only other out over own same should some such '
  + 'than through under until very while why yes yeah okay ok look well really actually going gonna thing things kind '
  + 'sort lot little bit one two three first second next last today week year new now still even much many way time '
  + 'disney world walt florida buzz park parks resort resorts guest guests people fans story news update'
).split(' '));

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

// Licensed characters are not depicted. Their venue or medium is shown instead.
const CHARACTER_RE = /\b(mickey|mickey mouse|minnie|minnie mouse|donald duck|goofy|pluto|daisy duck|chip and dale|winnie the pooh|pooh|tigger|eeyore|pinocchio|darth vader|stormtroopers?|mandalorian|grogu|chewbacca|kylo ren|luke skywalker|princess leia|yoda|elsa|olaf|moana|stitch|belle|ariel|cinderella(?! castle)|rapunzel|pascal|simba|pumbaa|timon|nala|woody|buzz lightyear|jessie|sully|mike wazowski|lightning mcqueen|mater|nemo|dory|dumbo|bambi|peter pan|tinker bell|aladdin|jasmine|genie|mulan|pocahontas|tiana|merida|raya|mirabel|hercules|tarzan|jack sparrow|captain america|spider-man|iron man|thor|hulk|groot|rocket raccoon|maleficent|cruella|ursula|hades|scar|jafar|oswald|figment|orange bird|harry potter|hermione|dumbledore|walt disney(?! world)|walt(?! disney world))\b/gi;

const PERSON_CUE = /\b(actor|actress|singer|star|celebrity|ceo|executive|president|chairman|imagineer|artist|artists|author|narrator|host|comedian|musician|performer|performers|director|chef)\b/i;

function clean(value, max = 400) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function tokens(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !STOP.has(t))
    .map((t) => t.replace(/(ies)$/, 'y').replace(/([^s])s$/, '$1'));
}

function overlap(a, b) {
  const left = new Set(tokens(a));
  const right = new Set(tokens(b));
  if (!left.size || !right.size) return 0;
  let hit = 0;
  for (const t of left) if (right.has(t)) hit += 1;
  return hit / Math.min(left.size, right.size);
}

function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

function mentionsAvoided(text, avoid = []) {
  const value = normalizeDestination(text);
  CHARACTER_RE.lastIndex = 0;
  if (CHARACTER_RE.test(value)) {
    CHARACTER_RE.lastIndex = 0;
    return true;
  }
  const pattern = avoidPattern(avoid);
  return Boolean(pattern && pattern.test(value));
}

function stripAvoided(text, avoid = []) {
  let value = normalizeDestination(text).replace(CHARACTER_RE, ' ');
  const pattern = avoidPattern(avoid);
  if (pattern) value = value.replace(pattern, ' ');
  return value.replace(/['’]s\b/g, '').replace(/\s+/g, ' ').replace(/^[\s,;:'’-]+|[\s,;:'’-]+$/g, '').trim();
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
  return [story, ...sources.map((s) => `${s.title || ''} ${s.summary || ''}`)].join(' ');
}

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
    const name = m[1].replace(/['’]s$/, '');
    if (PLACE_WORD.test(name) || PARKS.some(([r]) => r.test(name)) || NOT_A_SUBJECT.test(name)) continue;
    const before = value.slice(Math.max(0, m.index - 30), m.index);
    const after = value.slice(m.index + name.length, m.index + name.length + 30);
    const possessive = /^['’]s\s+(?:new\s+)?(?:book|work|show|performance|film|movie|career|album|song|role|visit|appearance|art|collection|design|story|life)/i.test(after);
    if (PERSON_AFTER.test(after) || PERSON_BEFORE.test(before) || possessive) people.add(name);
  }
  return [...people];
}

const PLACE_WORD = /\b(resort|hotel|inn|lodge|club|studios|kingdom|springs|boardwalk|lagoon|lake|beach|world|land|street|square|plaza|gardens?|theatre|theater|pavilion|marketplace|mercantile|shop|store|gallery|art|cafe|café|restaurant|lounge|bar|grill|kitchen|bakery|tavern|hall|center|centre|mountain|mountains|castle|coaster|railway|railroad|express|safari|safaris|cruise|line|ship|parade|festival|processional|hours|tales|presents|display|exhibit|collection|tower|bay|island|islands|river|falls|trail|village|town|city|park|parks|experience|adventure|ride|run|tour|show|concert|party|night|nights|week|day|days|museum|house|manor|palace|mansion|tree|earth|spaceship|tron|monorail|skyliner|train|station|bridge|gate|entrance|pool|spa|suite|room|rooms|market|bazaar|emporium|boutique|outlet|factory|works|lab|academy|school|university|college|airport|terminal|port|harbor|harbour|pier|dock|wharf|quay|canal|cove|point|peak|ridge|valley|canyon|forest|jungle|oasis|meadow|field|fields|farm|ranch|camp|campground|cabins?|villas?|cottages?|bungalows?|tower|towers|grand|royal|polynesian|contemporary|wilderness|caribbean|riviera|coronado|yacht|swan|dolphin|saratoga|key west|port orleans|pop century|all-star|art of animation|animal kingdom lodge)\b/i;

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

function makeShot({ subject, location, lighting, prompt }) {
  const subj = clean(normalizeDestination(subject), 140).replace(/[.\s]+$/, '');
  const loc = clean(normalizeDestination(location || 'Disney World Resort'), 100).replace(/[.\s]+$/, '');
  const body = clean(normalizeDestination(prompt || ''), 420);
  return {
    subject: subj,
    location: loc,
    lighting: normalizeLighting(lighting, `${subj} ${body}`),
    prompt: body || `A clear, realistic view of ${subj}.`,
  };
}

function distinctShots(shots) {
  const out = [];
  for (const shot of shots) {
    if (!shot?.subject || shot.subject.length < 3) continue;
    if (out.some((prior) => prior.subject.toLowerCase() === shot.subject.toLowerCase() || overlap(prior.subject, shot.subject) >= 0.75)) continue;
    out.push(shot);
    if (out.length >= MAX_SHOTS) break;
  }
  return out;
}

/** Deterministic shots used when the brief writer is unavailable or returns too few. */
function fallbackShots({ story = '', sources = [], headline = '', avoid = [] } = {}) {
  const evidence = storyEvidence(story, sources);
  const sourceText = sources.map((s) => `${s.title}. ${s.summary || ''}`).join('. ');
  const summaryText = sources.map((s) => s.summary || '').join(' ');
  const storyLocation = locationFor(story);
  const location = storyLocation !== 'Disney World Resort' ? storyLocation : locationFor(sourceText);
  const lighting = lightingFor(`${sourceText} ${String(story).slice(0, 500)}`);
  const people = likelyPeople(evidence);
  const blocked = [...avoid, ...people];
  const candidates = [];
  const push = (subject, loc = location) => {
    const cleaned = stripAvoided(subject, blocked);
    if (!cleaned || cleaned.length < 4) return;
    if (!tokens(cleaned).length && !PARKS.some(([re]) => re.test(cleaned))) return;
    if (PERSON_CUE.test(cleaned) || mentionsAvoided(cleaned, blocked)) return;
    const where = cleaned.toLowerCase().includes(loc.toLowerCase()) ? '' : ` at ${loc}`;
    candidates.push(makeShot({
      subject: cleaned,
      location: loc,
      lighting: lightingFor(cleaned) === 'indoor' ? 'indoor' : lighting,
      prompt: `A clear, realistic photograph of ${cleaned}${where}.`,
    }));
  };

  const isPark = (n) => PARKS.some(([re]) => re.test(n) && n.split(' ').length <= 3);
  const names = namedPhrases(normalizeDestination(`${summaryText}. ${story}`).replace(/\bWalt Disney(?:['’]s)?\s+[A-Z]\w*/g, ''))
    .filter((n) => n.includes(' ') && n.split(' ').length <= 5 && !/^Disney['’]?s? (Resort|Hotel|Park)/i.test(n))
    .filter((n) => !isPark(n) && !mentionsAvoided(n, blocked) && !PERSON_CUE.test(n))
    .filter((n) => PLACE_WORD.test(n.split(' ').pop()) || /^(Art of|World of)\b/.test(n));
  const parkWords = /\b(magic|animal|kingdom|hollywood|studios|epcot|springs|lightning|lane|character|characters|wars|star)\b/;
  const objects = objectPhrases(`${sourceText.toLowerCase()}. ${sourceText.toLowerCase()}. ${story}`)
    .filter((o) => !mentionsAvoided(o, blocked) && !parkWords.test(o))
    .filter((o) => !/^(food|meal|menu|ride|rides|attraction|attractions|hotel|rooms?|shop|store|building|collection|sign|signage|labels?|model|models|tree|trees|lights|bar|pool|counter|entrance|track|construction|display|exhibit|transport|transportation|ears|bags?|hats?|shirts?)$/.test(o));

  const sentences = String(story).split(/(?<=[.!?])\s+/);
  const contextOf = (phrase) => {
    const i = sentences.findIndex((sentence) => sentence.toLowerCase().includes(phrase.toLowerCase()));
    for (let k = i; k >= 0 && k > i - 4; k -= 1) {
      const near = locationFor(sentences[k]);
      if (near !== 'Disney World Resort') return near;
    }
    return location;
  };
  const venue = names.find((n) => /\b(resort|hotel|inn|lodge|marketplace|mercantile|gallery|theatre|theater|pavilion|restaurant|cafe|café|lounge|museum|shop|store)\b/i.test(n) || /^Art of\b/.test(n));
  const isResort = (n) => /\b(resort|hotel|inn|lodge)\b/i.test(n);
  const placeOf = (n) => (isResort(n) ? n : location === 'Disney World Resort' ? n : `${n}, ${contextOf(n)}`);
  if (objects[0] && venue && !venue.toLowerCase().includes(objects[0].split(' ').pop())) push(objects[0], placeOf(venue));
  else if (objects[0]) push(objects[0], contextOf(objects[0]));
  for (const object of objects.slice(1, 4)) push(object, venue && isResort(venue) ? venue : contextOf(object));
  for (const name of names.slice(0, 2)) push(name, isResort(name) ? 'Disney World Resort' : contextOf(name));
  if (candidates.length < 3) {
    const head = objectPhrases(String(headline || '').toLowerCase())[0];
    if (head && !candidates.length) push(head);
    if (candidates[0]) {
      const lead = candidates[0];
      candidates.push(makeShot({ ...lead, subject: `wide view of ${lead.subject}`, prompt: `A wider view showing ${lead.subject} in its surroundings.` }));
      candidates.push(makeShot({ ...lead, subject: `close detail of ${lead.subject}`, prompt: `A closer view of ${lead.subject}.` }));
    } else {
      push(`an attraction entrance at ${location}`);
      push(`a walkway view of ${location}`);
    }
  }
  const shots = distinctShots(candidates);
  for (const candidate of candidates) {
    if (shots.length >= 3) break;
    if (!shots.some((shot) => shot.subject === candidate.subject)) shots.push(candidate);
  }
  return shots;
}

function shotPrompt(shot, { correction = '' } = {}) {
  const where = shot.subject.toLowerCase().includes(shot.location.toLowerCase()) ? '' : ` at ${shot.location}`;
  const lines = [
    `Subject: ${shot.subject}${where}.`,
    shot.prompt,
    LIGHTING[shot.lighting] || LIGHTING.daylight,
  ];
  if (correction) lines.push(`Fix this from the previous attempt: ${clean(correction, 300)}`);
  lines.push(STILL_STYLE);
  return normalizeDestination(lines.join('\n'));
}

function reviewQuestion(shot) {
  return [
    `Required subject: ${shot.subject}`,
    `Location: ${shot.location}`,
    `Intended lighting: ${shot.lighting}`,
    `Shot description: ${shot.prompt}`,
    'Does this image clearly and believably show the required subject in a plausible version of that location?',
  ].join('\n');
}

const STILL_REVIEW_INSTRUCTIONS = `Review this AI-generated photograph for a Disney World news podcast video using a practical standard.
PASS a photorealistic, believable image that clearly shows the required subject in a plausible version of the stated location.
This is an editorial illustration, not documentary evidence. Exact architecture, attraction layout, camera angle,
background placement, and secondary details are NOT rejection grounds.
Accept the intended lighting. Daylight, evening, night, and indoor scenes are all valid.
Reject only material, clearly visible problems:
- the image shows a different subject or an obviously wrong place
- cartoon, illustration, or visibly synthetic rendering
- a strong unnatural color cast that does not fit the intended lighting
- malformed people, merged or floating objects, or impossible geometry
- a posed or identifiable person as the central subject, or a recognizable fictional character
- readable text, captions, logos, or watermarks
- a blank or broken image
On acceptance return no issues and an empty correction.
On rejection describe the visible problem and the minimum correction needed.`;

const BRIEF_SYSTEM = `You plan photorealistic still images for one story in a Disney World news podcast video.
Return strict JSON only:
{"headline":"finished menu headline","description":"max 5 words, under 32 characters","avoid":["names of real people and fictional characters in the story"],"shots":[{"subject":"one concrete visible thing","location":"the real park, resort, or venue","lighting":"daylight|evening|night|indoor","prompt":"one or two sentences describing the photograph"}]}

headline: a complete, readable news headline of 3 to 8 words, at most 56 characters, in title case. Never a fragment of the host's speech.
description: a short finished phrase adding one detail, or an empty string.
avoid: every real person and every fictional or licensed character named in the story.
shots: write 5 distinct shots, best first. Each shot must be a different concrete subject taken from this same story, such as the attraction, venue, exhibit, product, food, merchandise, decor, or setting being discussed.
Rules for every shot:
- Depict a place or object. Never name or depict a real person, celebrity, or fictional character. If the story is about a person or character, show the venue, event setting, or product medium instead.
- Never include any name listed in avoid.
- Use only subjects supported by the story. Do not substitute an unrelated landmark.
- Keep the real location name. Write "Disney World Resort" instead of "Walt Disney World". If a venue is named after a person, describe the venue by what it is and where it is.
- Choose the lighting that fits the story and the place.
- Do not quote the narration. Do not ask for text, logos, crowds, or costumes.`;

function parseJson(raw) {
  const text = String(raw || '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Brief writer returned no JSON');
  return JSON.parse(text.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1'));
}

function validShot(raw, evidence, avoid) {
  if (!raw || typeof raw !== 'object') return null;
  const subject = clean(raw.subject, 140);
  if (subject.length < 3) return null;
  const shot = makeShot({ subject, location: raw.location, lighting: raw.lighting, prompt: raw.prompt });
  const all = `${shot.subject} ${shot.location} ${shot.prompt}`;
  if (mentionsAvoided(all, avoid)) return null;
  if (!isGrounded(`${shot.subject} ${shot.location} ${shot.prompt}`, evidence)) return null;
  return shot;
}

function validHeadline(value, evidence) {
  const text = fitHeadline(value, 64);
  const words = text.split(' ').filter(Boolean);
  if (words.length < 2 || words.length > 10) return '';
  if (/^(so|okay|ok|well|now|let'?s|i|we|and|but)\b/i.test(text)) return '';
  return isGrounded(text, evidence) ? text : '';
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
    required: ['headline', 'description', 'avoid', 'shots'],
    properties: {
      headline: str,
      description: str,
      avoid: { type: 'array', items: str },
      shots: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['subject', 'location', 'lighting', 'prompt'],
          properties: {
            subject: str,
            location: str,
            lighting: { type: 'string', enum: Object.keys(LIGHTING) },
            prompt: str,
          },
        },
      },
    },
  },
};

async function askWriter(aiText, system, payload, maxTokens = 1800) {
  if (typeof aiText.generateStructuredText === 'function') {
    return aiText.generateStructuredText(system, JSON.stringify(payload), BRIEF_SCHEMA, maxTokens);
  }
  const raw = await aiText.generateText(system, JSON.stringify(payload), maxTokens);
  return parseJson(raw);
}

function cleanAvoid(names) {
  return [...new Set(names.map((n) => clean(n, 80)))]
    .filter((n) => n.length >= 3 && !PARKS.some(([re]) => re.test(n)) && !/^disney/i.test(n))
    .slice(0, 20);
}

/** Build one story brief. Falls back to deterministic shots if the writer fails. */
async function writeStoryBrief({ aiText, story, sources = [], storyKey = '', episodeTitle = '' }) {
  const evidence = storyEvidence(story, sources);
  let parsed = null;
  let avoid = [];
  let written = [];
  if (aiText?.generateText) {
    for (let attempt = 1; attempt <= 2 && written.length < 2; attempt += 1) {
      try {
        const next = await askWriter(aiText, BRIEF_SYSTEM, {
          episode: episodeTitle,
          sources,
          story: String(story || '').slice(0, 7000),
        });
        if (!Array.isArray(next?.shots)) throw new Error('Brief writer returned no shots');
        avoid = cleanAvoid([...avoid, ...(Array.isArray(next.avoid) ? next.avoid : [])]);
        written = distinctShots([...written, ...next.shots.map((shot) => validShot(shot, evidence, avoid))])
          .filter((shot) => !mentionsAvoided(`${shot.subject} ${shot.location} ${shot.prompt}`, avoid));
        if (!parsed || !validHeadline(parsed.headline, evidence)) parsed = next;
      } catch (err) {
        console.warn(`[podcasts] Still brief writer attempt ${attempt} failed: ${err.message}`);
      }
    }
  }
  const headline = validHeadline(parsed?.headline, evidence) || fallbackHeadline({ story, sources });
  let shots = written;
  if (shots.length < 3) shots = distinctShots([...shots, ...fallbackShots({ story, sources, headline, avoid })]);
  return {
    version: BRIEF_VERSION,
    story_key: storyKey,
    headline,
    description: validDescription(parsed?.description, headline),
    avoid,
    shots,
    origin: written.length ? 'writer' : 'fallback',
  };
}

/** More distinct subjects from the same story after earlier ones failed. */
async function writeAlternateShots({ aiText, brief, story, sources = [], tried = [] }) {
  const evidence = storyEvidence(story, sources);
  let avoid = brief?.avoid || [];
  let shots = [];
  if (aiText?.generateText) {
    try {
      const parsed = await askWriter(aiText, `${BRIEF_SYSTEM}
The subjects in "tried" could not be used. Write 3 new shots of different subjects from this same story.
Prefer the venue, setting, or a simple physical object connected to the story. Do not repeat or rephrase a tried subject.`, {
        tried,
        avoid,
        sources,
        story: String(story || '').slice(0, 6000),
      }, 1200);
      avoid = cleanAvoid([...avoid, ...(Array.isArray(parsed.avoid) ? parsed.avoid : [])]);
      shots = (Array.isArray(parsed.shots) ? parsed.shots : [])
        .map((shot) => validShot(shot, evidence, avoid))
        .filter(Boolean);
    } catch (err) {
      console.warn(`[podcasts] Alternate still brief failed: ${err.message}`);
    }
  }
  const pool = [...shots, ...fallbackShots({ story, sources, headline: brief?.headline, avoid })];
  return distinctShots(pool.filter((shot) => !tried.some((t) => t.toLowerCase() === shot.subject.toLowerCase() || overlap(t, shot.subject) >= 0.75)));
}

/** Shots for an admin direction. The direction leads. */
async function writeDirectedShots({ aiText, direction, brief, story, sources = [] }) {
  const note = clean(direction, 500);
  const evidence = `${note} ${storyEvidence(story, sources)}`;
  let shots = [];
  let avoid = brief?.avoid || [];
  if (aiText?.generateText) {
    try {
      const parsed = await askWriter(aiText, `${BRIEF_SYSTEM}
The editor gave a direction. The first shot must follow that direction closely. The next two shots are different views of what the direction asks for.`, {
        direction: note,
        avoid,
        sources,
        story: String(story || '').slice(0, 4000),
      }, 1200);
      avoid = cleanAvoid([...avoid, ...(Array.isArray(parsed.avoid) ? parsed.avoid : [])]);
      shots = (Array.isArray(parsed.shots) ? parsed.shots : [])
        .map((shot) => validShot(shot, evidence, avoid))
        .filter(Boolean);
    } catch (err) {
      console.warn(`[podcasts] Directed still brief failed: ${err.message}`);
    }
  }
  if (!shots.length) {
    const subject = stripAvoided(note, avoid);
    if (subject.length >= 3) {
      const where = locationFor(note);
      shots = [makeShot({
        subject: subject.slice(0, 140),
        location: where !== 'Disney World Resort' ? where : brief?.shots?.[0]?.location || locationFor(story),
        lighting: lightingFor(note),
        prompt: subject,
      })];
    }
  }
  return shots.slice(0, 3);
}

/** Drop a reviewer correction that would reintroduce an avoided name. */
function safeCorrection(correction, avoid = []) {
  const text = clean(normalizeDestination(correction), 300);
  return text && !mentionsAvoided(text, avoid) ? text : '';
}

/** Order shots for one still so siblings start on different subjects. */
function shotsForStill(brief, index, { skip = [] } = {}) {
  const shots = brief?.shots || [];
  if (!shots.length) return [];
  const start = Math.max(0, Number(index) || 0) % shots.length;
  const rotated = [...shots.slice(start), ...shots.slice(0, start)];
  const skipped = new Set(skip.map((s) => String(s).toLowerCase()));
  return rotated.filter((s) => !skipped.has(s.subject.toLowerCase()));
}

module.exports = {
  BRIEF_VERSION,
  LIGHTING,
  STILL_REVIEW_INSTRUCTIONS,
  STILL_SIZE,
  STILL_STYLE,
  distinctShots,
  fallbackHeadline,
  fallbackShots,
  fitHeadline,
  isGrounded,
  lightingFor,
  mentionsAvoided,
  overlap,
  reviewQuestion,
  safeCorrection,
  shotPrompt,
  shotsForStill,
  validDescription,
  validHeadline,
  writeAlternateShots,
  writeDirectedShots,
  writeStoryBrief,
};
