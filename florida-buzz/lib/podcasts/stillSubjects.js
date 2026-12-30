'use strict';

/**
 * Rules for what a podcast still may show.
 * - Real venues named after people or characters are places, not people.
 * - A subject must name something from the story clearly enough that it can be
 *   read only one way ("ships" alone can be drawn as spaceships).
 * - A Disney or Star Wars character may be shown only when the story mentions it.
 *   Real people, and characters from elsewhere, never are.
 */

const STORY_CHARACTERS = 'lightning mcqueen|winnie the pooh|captain america|queen of hearts|stormtroopers?|luke skywalker|buzz lightyear|rocket raccoon|jiminy cricket|chip and dale|princess leia|mike wazowski|anna and elsa|mickey mouse|minnie mouse|jack sparrow|cheshire cat|donald duck|darth vader|mandalorian|tinker bell|orange bird|daisy duck|cinderella|pocahontas|spider-man|maleficent|clarabelle|shelliemay|snow white|judy hopps|nick wilde|pinocchio|chewbacca|peter pan|boba fett|baby yoda|edna mode|kylo ren|rapunzel|hercules|iron man|han solo|aladdin|jasmine|mirabel|cruella|figment|mickey|minnie|tigger|eeyore|stitch|pascal|pumbaa|jessie|merida|tarzan|ursula|oswald|ahsoka|vader|ewoks?|piglet|sulley|baymax|goofy|pluto|grogu|moana|belle|ariel|simba|timon|woody|sully|mater|dumbo|bambi|genie|mulan|tiana|groot|hades|jafar|r2-d2|c-3po|duffy|pooh|yoda|elsa|olaf|nala|nemo|dory|raya|thor|hulk|scar|bb-8';
const NEVER_SHOWN = 'harry potter|hermione|dumbledore|walt disney|walt';
const CHARACTERS = `${STORY_CHARACTERS}|${NEVER_SHOWN}`;
const CHARACTER_RE = new RegExp(`\\b(${CHARACTERS})\\b`, 'gi');
const STORY_CHARACTER_RE = new RegExp(`\\b(${STORY_CHARACTERS})\\b`, 'gi');
/** News sites whose names contain a character. Quoting one does not make the story about that character. */
const SITE_NAMES = /\bmickey ?visit\b|\bmickey ?news\b|\bblog ?mickey\b/gi;
const SAME_CHARACTER = { 'mickey mouse': 'mickey', 'minnie mouse': 'minnie', 'winnie the pooh': 'pooh', 'baby yoda': 'grogu', vader: 'darth vader', stormtroopers: 'stormtrooper', ewoks: 'ewok', sulley: 'sully' };

/**
 * Disney and Star Wars characters named in a text, one name each.
 * `venues` also counts names inside places, such as "Chef Mickey's".
 */
function charactersIn(text, { venues = false } = {}) {
  const value = String(text || '').replace(SITE_NAMES, ' ');
  const found = (venues ? value : maskVenues(value)).match(STORY_CHARACTER_RE) || [];
  // A lowercase "stitch", "scar" or "genie" is an ordinary word.
  return [...new Set(found.filter((name) => /^[A-Z]/.test(name)).map((name) => SAME_CHARACTER[name.toLowerCase()] || name.toLowerCase()))];
}

/** Remove names the story may show, so what is left is only what it may not. */
function maskCharacters(text, allowed = []) {
  return allowed.length
    ? String(text || '').replace(STORY_CHARACTER_RE, (name) => (allowed.includes(SAME_CHARACTER[name.toLowerCase()] || name.toLowerCase()) ? ' ' : name))
    : String(text || '');
}

/**
 * Venues whose names contain a person or character.
 * `prompt` is the wording sent to the image model when the name itself could be
 * read as a request to depict that person. `looks` is what a visitor would see.
 */
const VENUES = [
  {
    name: 'Walt Disney Presents',
    prompt: 'the Disney history exhibit gallery',
    looks: 'an indoor museum-style gallery with glass display cases, scale models, framed photographs and curved wall panels',
  },
  { name: "Walt Disney's Carousel of Progress", prompt: 'the Carousel of Progress theater' },
  { name: 'Walt Disney World Railroad', prompt: 'the Magic Kingdom steam railroad' },
  { name: 'Walt Disney World Swan', prompt: 'the Swan resort hotel' },
  { name: 'Walt Disney World Dolphin', prompt: 'the Dolphin resort hotel' },
  { name: 'Walt Disney Theater', prompt: 'the ship theater' },
  { name: 'Walt Disney Theatre', prompt: 'the ship theater' },
  { name: 'Walt Disney Family Museum', prompt: 'the Disney family history museum' },
  { name: 'Walt Disney Concert Hall', prompt: 'the concert hall' },
  { name: 'America Gardens Theatre', looks: 'an open-air amphitheatre with rows of benches facing a covered stage beside World Showcase Lagoon, with no dome and no enclosed building' },
  { name: 'Mombasa Marketplace', looks: 'a bright white two-story East African style market building; inside, wooden shelves and tables of goods' },
  { name: 'The Art of Disney', looks: 'an indoor gallery shop with framed artwork on the walls and sculptures in glass cases' },
  ...[
    'Cinderella Castle', "Cinderella's Royal Table", 'Prince Charming Regal Carrousel', "Peter Pan's Flight",
    'The Many Adventures of Winnie the Pooh', "Mickey's PhilharMagic", 'Mickey & Minnie’s Runaway Railway',
    "Mickey and Minnie's Runaway Railway", 'Mickey Shorts Theater', "Mickey's Not-So-Scary Halloween Party",
    "Mickey's Very Merry Christmas Party", "Chef Mickey's", "Sir Mickey's", "Goofy's Candy Company", "Goofy's Glaciers",
    'The Barnstormer', 'Dumbo the Flying Elephant', "Buzz Lightyear's Space Ranger Spin", "Woody's Lunch Box",
    "Jessie's Critter Carousel", "Roundup Rodeo BBQ", 'Under the Sea ~ Journey of The Little Mermaid', "Ariel's Grotto",
    'Enchanted Tales with Belle', "Tiana's Bayou Adventure", "Tiana's Palace", 'Journey Into Imagination with Figment',
    'The Seas with Nemo & Friends', 'The Seas with Nemo and Friends', 'Finding Nemo: The Big Blue... and Beyond!',
    'Turtle Talk with Crush', 'Journey of Water, Inspired by Moana', 'Journey of Water', 'Minnie Van', 'Minnie Vans',
    "Topolino's Terrace", "Pooh's Thotful Shop", 'The Magic Carpets of Aladdin', 'Swiss Family Treehouse',
    'The Wizarding World of Harry Potter', 'Harry Potter and the Forbidden Journey', 'Harry Potter and the Escape from Gringotts',
    "Hagrid's Magical Creatures Motorbike Adventure", "Oga's Cantina", "Savi's Workshop", "Gaston's Tavern",
    "Casey's Corner", "Tony's Town Square Restaurant", "Tony's Town Square", "Chef Art Smith's Homecomin'",
    "Chef Art Smith's Homecomin", "Jock Lindsey's Hangar Bar", "Gideon's Bakehouse", "Wolfgang Puck Bar & Grill",
    'Jaleo by José Andrés', 'Frontera Cocina', 'Morimoto Asia', "Amorette's Patisserie", "Todd English's bluezoo",
    "Olivia's Cafe", "Sebastian's Bistro", "Remy's Ratatouille Adventure",
  ].map((name) => ({ name })),
  { name: 'Guardians of the Galaxy: Cosmic Rewind' },
];

/** Rides, shows and landmarks. The short names people say are places too, even when a film shares the name. */
const ATTRACTIONS = [
  'TRON Lightcycle / Run', 'TRON Lightcycle Run', 'TRON Lightcycle', 'TRON', 'Cosmic Rewind', 'Haunted Mansion',
  'Pirates of the Caribbean', 'Jungle Cruise', 'Space Mountain', 'Big Thunder Mountain Railroad', 'Big Thunder Mountain',
  'Seven Dwarfs Mine Train', "it's a small world", 'PeopleMover', 'Carousel of Progress', 'Astro Orbiter', 'Mad Tea Party',
  'Monsters, Inc. Laugh Floor', 'Country Bear Musical Jamboree', 'Country Bear Jamboree', 'Hall of Presidents',
  'Tomorrowland Speedway', 'Spaceship Earth', 'Test Track', "Soarin' Around the World", "Soarin'", 'Mission: SPACE',
  'Living with the Land', 'Frozen Ever After', 'Gran Fiesta Tour', 'Slinky Dog Dash', 'Toy Story Mania', 'Alien Swirling Saucers',
  'Millennium Falcon: Smugglers Run', 'Smugglers Run', 'Star Wars: Rise of the Resistance', 'Rise of the Resistance', 'Star Tours',
  'Tower of Terror', 'The Hollywood Tower Hotel', "Rock 'n' Roller Coaster", 'Fantasmic!', 'Fantasmic', 'Avatar Flight of Passage',
  'Flight of Passage', "Na'vi River Journey", 'Kilimanjaro Safaris', 'Expedition Everest', 'Kali River Rapids', 'DINOSAUR',
  'Tree of Life', 'Festival of the Lion King', 'Cinderella Castle', 'VelociCoaster', 'Stardust Racers',
];

const VENUE_NOUN = 'Adventures?|Railway|Railroad|Flight|Table|Castle|Terrace|Restaurant|Cafe|Café|Theater|Theatre|Tavern|Grotto|Hall|Spin|Voyage|Journey|Palace|Kitchen|Bakehouse|Bakery|Patisserie|Lounge|Bar|Grille?|Diner|Bistro|Cantina|Shop|Shoppe|Store|Emporium|Gallery|Museum|Presents|Party|Carousel|Carrousel|Treehouse|Island|Lagoon|Village|Station|Workshop|Boutique|Market|Marketplace';
const TOKEN = 'Namedvenue';

function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const venuePattern = (name) => escapeRe(name).replace(/['’]/g, "['’]").replace(/\s+/g, '\\s+');
const VENUE_RE = new RegExp(
  `(?<![\\w])(?:${[...VENUES.map((v) => v.name), ...ATTRACTIONS].sort((a, b) => b.length - a.length).map(venuePattern).join('|')})(?![\\w])`,
  'gi'
);

const titleCased = (name) => name.replace(/(^|[\s-])([a-z])/g, (_, gap, ch) => `${gap}${ch.toUpperCase()}`);

/** Named places such as "Tiana's Bayou Adventure" that are not in the list above. */
function namedAfterPattern(avoid = []) {
  const names = [
    ...CHARACTERS.split('|').map(titleCased),
    ...avoid.map((n) => String(n || '').trim()).filter((n) => n.length >= 3).map(escapeRe),
  ];
  const word = '(?:&|and|of|the|in|with|on|[A-Z][\\w’\'.:-]*)';
  return new RegExp(`(?<!\\w)(?:${names.join('|')})(?:['’]s?)?(?:\\s+${word}){0,5}?\\s+(?:${VENUE_NOUN})(?!\\w)`, 'g');
}

/** Replace real venue names with a neutral word so name checks see only people and characters. */
function maskVenues(text, avoid = []) {
  return String(text || '').replace(VENUE_RE, TOKEN).replace(namedAfterPattern(avoid), TOKEN);
}

function isVenueName(name) {
  return maskVenues(name).trim() === TOKEN;
}

const ATTRACTION_RE = new RegExp(`(?<!\\w)(?:${[...ATTRACTIONS].sort((a, b) => b.length - a.length).map(venuePattern).join('|')})(?!\\w)`, 'gi');

/** Rides and landmarks named in a text, each under one name: "TRON Lightcycle / Run" and "TRON" match. */
function attractionsIn(text) {
  return [...new Set((String(text || '').match(ATTRACTION_RE) || []).map((name) => {
    const short = name.toLowerCase();
    return /^tron\b/.test(short) ? 'tron' : short;
  }))];
}

const PLACE_NAME = /\b(?:rides?|coaster|roller coaster|run|rewind|mansion|railway|railroad|cruise|mountain|cay|island|pavilion|theat(?:er|re)|resort|hotel|inn|lodge|restaurant|cafe|café|lounge|marketplace|mercantile|gallery|museum|castle|speedway|safaris?|point|springs|studios|kingdom|center|village)$/i;
const BUSINESS = 'stores?|shops?|boutiques?|retailers?|brands?|storefronts?|restaurants?|bakery|chain';

/** A whole film or show is not a person, so its name alone is no reason to drop a subject. */
const FRANCHISE = /^(?:star wars|marvel|pixar|guardians of the galaxy|frozen|toy story|cars|zootopia|encanto|avatar|the lion king|inside out|monsters,? inc\.?)$/i;

/**
 * A name the writer lists to avoid that is really a ride, venue, store, brand or film.
 * People are never cleared, even when a shop carries their name.
 */
function isPlaceOrBrand(name, evidence = '', people = []) {
  const value = String(name || '').trim();
  if (isVenueName(value) || FRANCHISE.test(value)) return true;
  if (new RegExp(CHARACTER_RE.source, 'i').test(maskVenues(value))) return false;
  if (people.some((person) => person.toLowerCase().includes(value.toLowerCase()) || value.toLowerCase().includes(person.toLowerCase()))) return false;
  if (PLACE_NAME.test(value) || /^(?:the )?(?:florida )?buzz(?: board)?$/i.test(value)) return true;
  const said = venuePattern(value);
  return new RegExp(
    `(?<!\\w)${said}(?:['’]s)?(?:\\s+[\\w’'-]+){0,3}\\s+(?:${BUSINESS})\\b`
    + `|\\b(?:${BUSINESS})(?:,| like| such as| called| named)?\\s+${said}(?!\\w)`
    + `|(?<!\\w)${said}(?:\\s+[\\w’'-]+){0,6}\\s+clos(?:ed|es|ing|ure)\\b`, 'i'
  ).test(String(evidence));
}

/** Run `fn` on text with venue names held aside, then put the names back. */
function keepingVenues(text, avoid, fn) {
  const held = [];
  const hold = (match) => { held.push(match); return `${TOKEN}${held.length - 1}x`; };
  const masked = String(text || '').replace(VENUE_RE, hold).replace(namedAfterPattern(avoid), hold);
  return fn(masked).replace(new RegExp(`${TOKEN}(\\d+)x`, 'g'), (_, i) => held[Number(i)]);
}

/** Wording for the image model. A venue named after Walt Disney is described, not named. */
function promptVenueNames(text) {
  let value = String(text || '');
  for (const venue of VENUES) {
    if (venue.prompt) value = value.replace(new RegExp(`(?:\\bthe\\s+)?${venuePattern(venue.name)}(?!\\w)`, 'gi'), venue.prompt);
  }
  return value;
}

/** What a named venue really looks like, when that is known. */
function venueLooks(text) {
  const value = String(text || '');
  const venue = VENUES.find((v) => v.looks && new RegExp(venuePattern(v.name.replace(/^The /, '')), 'i').test(value));
  return venue ? venue.looks : '';
}

const STOP = new Set((
  'a an and are as at be been but by for from had has have he her his i in into is it its me my of on or our she so '
  + 'that the their them then there these they this those to too up us was we were what when where which who will with '
  + 'would you your about after again all also any because before being both can could did do does doing down during '
  + 'each few further here how if just more most no nor not now off once only other out over own same should some such '
  + 'than through under until very while why yes yeah okay ok look well really actually going gonna thing things kind '
  + 'sort lot little bit one two three first second next last today week year new now still even much many way time '
  + 'disney disneys world worlds walt florida buzz park parks resort resorts guest guests people fans story news update'
).split(' '));

function tokens(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/\bafter hours\b/g, 'afterhours')
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !STOP.has(t))
    .map((t) => t.replace(/^transportation$/, 'transport').replace(/(ies)$/, 'y').replace(/([^s])s$/, '$1'));
}

const words = (list) => new Set(tokens(list));

/** Words that describe or frame a subject but cannot identify it alone. */
const GENERIC_WORDS = words(
  'ride rides attraction attractions ship boat vessel model display exhibit exhibition panel collection item items product '
  + 'products merchandise artifact building structure room area space place location spot scene view entrance exit walkway '
  + 'pathway path wall counter table shelf case stage sign signage label experience offering event show shows character '
  + 'franchise option detail details close closeup wide interior exterior inside outside section part photo photograph image '
  + 'picture front back side corner background large small giant huge big tiny newer older latest recent popular famous iconic '
  + 'classic beautiful colorful special unique general various empty indoor outdoor nearby central main real modern traditional '
  + 'scale miniature shop store restaurant hotel lobby tree light car vehicle train coaster figure statue sculpture art artwork '
  + 'book food drink snack meal menu souvenir gift animal plant water sky magic kingdom animal hollywood studio spring epcot '
  + 'orlando hour date day night evening morning season generic typical'
);

/** Nouns the host mentions in passing. Without a name they never identify a story. */
const PASSING_NOUNS = words('ride attraction show character park experience option thing event offering item place area building walkway entrance');

function meaningfulTokens(subject) {
  return tokens(subject).filter((t) => !GENERIC_WORDS.has(t));
}

/** Why a subject could be misread, or an empty string when it is clear. */
function subjectProblem(subject, evidence = '') {
  const all = tokens(subject);
  const specific = meaningfulTokens(subject);
  if (!specific.length) return 'does not say which one, so it could be drawn as something unrelated';
  if (all.length < 2 && !isVenueName(subject) && all[0] !== 'afterhours') return 'is a single word without context';
  if (evidence) {
    const hay = new Set(tokens(evidence));
    if (!specific.some((t) => hay.has(t))) return 'is not something this story talks about';
  }
  return '';
}

/**
 * Add the story's own object to a subject that is too vague by itself.
 * Returns an empty string when the subject is not really part of the story.
 */
function completeSubject(subject, topic, evidence = '') {
  const text = String(subject || '').replace(/\s+/g, ' ').trim();
  const problem = subjectProblem(text, evidence);
  if (!problem) return text;
  const all = tokens(text);
  if (!all.length || !topic || subjectProblem(topic)) return '';
  const hay = new Set(tokens(evidence));
  if (!all.some((t) => hay.has(t))) return '';
  if (!meaningfulTokens(text).length && PASSING_NOUNS.has(all[all.length - 1])) return '';
  const joined = `${text}, ${topic}`;
  return subjectProblem(joined, evidence) ? '' : joined;
}

const ABSTRACT = words('exit report update plan announcement change news detail rumor claim question debate dilemma decision departure arrival debut return week month future');

/** "Exit Report" names no object, so a picture cannot be about it. */
const isAbstractTopic = (topic) => tokens(topic).every((t) => ABSTRACT.has(t));

/** The subject without the story context added by completeSubject. */
function subjectCore(subject, topic) {
  const text = String(subject || '');
  const tail = topic ? `, ${topic}` : '';
  return tail && text.toLowerCase().endsWith(tail.toLowerCase()) ? text.slice(0, -tail.length) : text;
}

const TITLE_BREAK = /^(returns?|returning|arrives?|now|requires?|gets?|greets?|appears?|closes?|closed|closing|opens?|opening|brought|brings?|sees?|sold|is|are|has|have|will|debuts?|adds?|launch|launches|coming|comes|after|amid|before|for|fans?|explained|guide|listed|lists?|available|reopens?|expands?|starts?|begins?|ends?|moves?|raises?|drops?|offers?|features?|shines?|performers|dates?|at|in|to|with|by|from|on|as|vs\.?|how|what|why|when|or)$/i;
const MONTH = /^(january|february|march|april|may|june|july|august|september|october|november|december|\d{4})$/i;

/** The thing an article title is about: "Disney Cruise Line Display Returns to ..." -> "Disney Cruise Line Display". */
function titleTopic(title, { people = [], summary = '', objectsIn = () => [] } = {}) {
  let text = String(title || '').replace(/‘([^’]*)’/g, '$1').replace(/[“”"]/g, '').split(/\s*[:|]\s*/)[0].trim();
  for (const person of people) text = text.replace(new RegExp(`${escapeRe(person)}(?:['’]s)?`, 'gi'), ' ');
  text = text.replace(/\bWalt Disney World\b/gi, 'Disney World').replace(/\s+/g, ' ').trim();
  text = text.replace(/\b(Disney|Star Wars|Marvel|Pixar)(?:(?:,| and| &) (?:Disney|Star Wars|Marvel|Pixar))+\s+/g, '');
  const parts = text.split(' ').filter(Boolean);
  const take = (from) => {
    const out = [];
    for (let i = from; i < parts.length; i += 1) {
      const afterHours = /^after$/i.test(parts[i]) && /^hours$/i.test(parts[i + 1] || '');
      if (!afterHours && TITLE_BREAK.test(parts[i])) break;
      if (MONTH.test(parts[i])) { if (out.length) break; continue; }
      out.push(parts[i]);
      if (afterHours) { out.push(parts[i + 1]); i += 1; }
    }
    return out.join(' ').replace(/[,;.]+$/, '').replace(/\s+(and|or|the|of)$/i, '').trim();
  };
  for (let i = 0; i < parts.length; i += 1) {
    if (i > 0 && !TITLE_BREAK.test(parts[i - 1])) continue;
    const topic = take(i);
    if (!meaningfulTokens(topic).length) continue;
    if (tokens(topic).length > 1) return topic;
    const noun = objectsIn(String(summary).toLowerCase()).find((o) => /\b(store|shop|restaurant|lounge|cafe|café|bakery|hotel|bar)$/.test(o));
    return noun ? `${topic} ${noun}` : topic;
  }
  return '';
}

module.exports = {
  CHARACTER_RE,
  GENERIC_WORDS,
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
};
