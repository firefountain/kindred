// One set of names for the tags every source gives a book. StoryGraph, Hardcover,
// DoesTheDogDie and the book-detail sources each spell things their own way
// ("Dystopias", "dystopian", "Fiction / Dystopian"; "An animal dies", "animal
// death"), and Hardcover's tags mix in readers' own shelf names ("owned-epub",
// "src-goodreads"). Each raw tag becomes one or more standard names, or nothing.

/* ---------------------------------------------------------------- spelling */

const fold = text => String(text || '').normalize('NFKD').replace(/[̀-ͯ]/g, '');
// `- "violence"`, `Genre.Fantasy`, `Theme.Friendship & Trust`.
export const tidy = text => fold(text).replace(/[’‘`]/g, "'").replace(/^[\s\-–"'“”#]+|[\s"'“”]+$/g, '').replace(/^(genre|theme|category|subject|mood)\./i, '').replace(/\s+/g, ' ').trim();

const singular = word => {
  if (word.length <= 3 || /(ss|us|is|ics)$/.test(word)) return word;
  if (/ies$/.test(word)) return `${word.slice(0, -3)}y`;
  if (/(ch|sh|x)es$/.test(word)) return word.slice(0, -2);
  return word.endsWith('s') ? word.slice(0, -1) : word;
};
/** The key a tag is compared by: lower case, "and" for "&", singular. */
export const keyOf = text => tidy(text).toLowerCase()
  .replace(/&/g, ' and ').replace(/[‐‑–—_-]+/g, ' ').replace(/[^\p{L}\p{N} '/]+/gu, ' ').replace(/\s+/g, ' ').trim()
  .split(' ').map(singular).map(word => (word.length > 4 ? word.replace(/ie$/, 'y') : word)).join(' ');

const title = text => tidy(text).replace(/(^|[\s(/-])(\p{Ll})/gu, (_, before, letter) => before + letter.toUpperCase());
const sentence = text => { const value = tidy(text); return value.charAt(0).toUpperCase() + value.slice(1); };

/* ------------------------------------------------------------ what is in it */

// Standard name: other spellings. StoryGraph's own names are the standard ones.
const CONTENT = {
  Death: ['dying', 'death imagery', 'death mentioned'],
  Violence: ['graphic violence', 'fantasy violence', 'violence against women'],
  Gore: ['blood and gore', 'graphic gore'],
  Blood: [],
  Murder: ['crimes murder', 'homicide'],
  Torture: [],
  'Gun violence': ['guns', 'shooting', 'mass/school shootings', 'mass shootings', 'school shootings'],
  War: ['warfare'],
  Genocide: [],
  Terrorism: [],
  'Police brutality': [],
  Kidnapping: ['abduction'],
  Confinement: ['captivity', 'captivity themes', 'imprisonment', 'forced institutionalization'],
  Slavery: [],
  Trafficking: ['human trafficking', 'sex trafficking'],
  Cannibalism: [],
  'Body horror': [],
  'Injury/Injury detail': ['injury', 'injury detail', 'injuries'],
  'Fire/Fire injury': ['fire', 'fire injury', 'burning'],
  'Car accident': ['car crash'],
  'Sexual content': ['explicit sexual content', 'sex', 'smut', 'nudity', 'spice'],
  'Sexual assault': ['rape', 'sexual violence', 'sexual abuse', 'rape mentioned', 'child sexual assault'],
  'Sexual harassment': [],
  'Dubious consent': ['dubcon', 'dub con'],
  Incest: [],
  Pedophilia: ['adult/minor relationship'],
  'Child death': ['death of a child', 'infanticide'],
  'Death of parent': ['parental death', 'death of a parent'],
  'Death of a sibling': [],
  'Death of a friend': [],
  'Animal death': ['death of an animal', 'pet death'],
  'Animal cruelty': ['animal abuse'],
  'Child abuse': [],
  'Domestic abuse': ['domestic violence'],
  'Emotional abuse': ['psychological abuse', 'manipulation', 'gaslighting'],
  'Physical abuse': ['abuse', 'past abuse', 'third party abuse'],
  'Toxic relationship': ['possessive/obsessive lover', 'toxic friendship', 'obsession', 'power imbalance'],
  Stalking: [],
  Bullying: [],
  Suicide: ['suicide attempt'],
  'Suicidal thoughts': ['suicidal ideation'],
  'Self harm': ['self-harm', 'self injury'],
  'Mental illness': ['schizophrenia/psychosis', 'psychosis', 'schizophrenia', 'mental health'],
  Depression: [],
  'Panic attacks': ['panic attacks/disorders', 'anxiety'],
  PTSD: ['trauma', 'mental trauma'],
  'Eating disorder': [],
  Grief: ['loss', 'bereavement'],
  Abandonment: [],
  'Drug use': ['drug abuse', 'drugs', 'substance abuse', 'overdose'],
  Alcohol: ['drinking'],
  Alcoholism: [],
  Addiction: [],
  'Medical content': ['medical trauma', 'hospital'],
  'Terminal illness': [],
  'Chronic illness': [],
  Cancer: [],
  Dementia: [],
  'Pandemic/Epidemic': ['pandemic', 'epidemic', 'emic/epidemic', 'plague', 'outbreak', 'virus'],
  Pregnancy: ['childbirth'],
  Miscarriage: ['stillbirth'],
  Abortion: [],
  Infertility: [],
  Infidelity: ['cheating', 'adultery'],
  Vomit: ['vomiting'],
  Excrement: [],
  Racism: ['racial slurs', 'hate crime', 'racial violence'],
  'Religious bigotry': ['islamophobia', 'antisemitism'],
  Xenophobia: ['deportation'],
  Colonisation: ['colonization', 'colonialism'],
  Misogyny: ['sexism'],
  Homophobia: ['lesbophobia', 'biphobia', 'queerphobia', 'outing'],
  Transphobia: ['deadnaming', 'dysphoria'],
  Ableism: [],
  Classism: [],
  Fatphobia: ['fatphobia2', 'body shaming'],
  Cursing: ['swearing', 'profanity'],
  Religion: ['cults', 'religious trauma'],
};

// Book-detail genres and reader tags that are not about what happens.
const NOT_CONTENT = /^(p|magic|bdsm|chase|primal|identity|betrayal|age gap)$|romance|lovers|mates|harem|why.choose|retelling|intrigue|politics|atmosphere|omegaverse|^rated|mature themes|protagonist|dark humou?r|dark fantasy|gothic horror|psychological (horror|suspense)|existential|^spice|intensity|dark themes|merge tag|dark magic|supernatural|creative anatomy|organi[sz]ed crime|forced proximity|occult|dystopian themes|imagery$|peril$|wealth disparity|consent$|safe sane|negotiation/;
// "Mentions of rape", "Suicide (mentioned)", "Past child abuse": the topic itself.
const unqualified = text => text.replace(/^(mentions? of|past|attempted|threats? of|implied|off.page|recounted)\s+/i, '')
  .replace(/\s*\((mentioned|implied|off.page|past|recounted)\)|\s+(mentioned|recounted|themes?)$/i, '').trim();

// DoesTheDogDie asks questions ("Does a dog die?"); its answers become the standard names they mean.
const PHRASES = [
  [/suicid(al|e) ideation|suicidal/, ['Suicidal thoughts']],
  [/abuse by parent|parental abuse|violence against children|child endangerment/, ['Child abuse']],
  [/neglect|abandon/, ['Abandonment']],
  [/trauma|flashback/, ['PTSD']],
  [/manipulat|gaslight|coercive control/, ['Emotional abuse']],
  [/abusive relationship|possessive|toxic|obsessi/, ['Toxic relationship']],
  [/explicit|kink|smut|sex scene|sexual content|breath play|sex toy|nudity/, ['Sexual content']],
  [/coercion|non.?con|rape|sexual (assault|abuse|violence)/, ['Sexual assault']],
  [/student.teacher|teen.adult|underage|minor is sexuali/, ['Pedophilia']],
  [/dead bod|corpse/, ['Death']],
  [/mental (health|illness)|psycholog|mentally ill/, ['Mental illness']],
  [/murder/, ['Murder']],
  [/religio|\bcults?\b/, ['Religion']],
  [/terroris/, ['Terrorism']],
  [/\b(dog|cat|horse|pet|animal|bird)s? (dies|die|is killed|are killed|is put down|death)/, ['Animal death']],
  [/\banimal(s)? (is |are )?(abused|hurt|harmed|tortured|mistreated)|animal cruelty/, ['Animal cruelty']],
  [/blood\/gore|\bgore\b/, ['Gore', 'Blood']],
  [/\bblood\b/, ['Blood']],
  [/sexually assaulted|\braped?\b|sexual assault/, ['Sexual assault']],
  [/\b(kid|child|baby|babies|infant|teen)s? (dies|die|is killed|are killed)/, ['Child death']],
  [/\b(parent|mother|father|mom|dad)s? (dies|die|is killed)/, ['Death of parent']],
  [/\b(sibling|brother|sister)s? (dies|die|is killed)/, ['Death of a sibling']],
  [/suicide|kills (himself|herself|themself|themselves)/, ['Suicide']],
  [/self.?harm|cuts (himself|herself|themself)/, ['Self harm']],
  [/vomit|throws up/, ['Vomit']],
  [/gun violence|\bshot\b|shooting/, ['Gun violence']],
  [/tortur/, ['Torture']],
  [/burned alive|burns? to death|\bfire\b/, ['Fire/Fire injury']],
  [/car (crash|accident)/, ['Car accident']],
  [/stalk/, ['Stalking']],
  [/kidnap|abduct/, ['Kidnapping']],
  [/cannibal/, ['Cannibalism']],
  [/miscarr|stillbirth/, ['Miscarriage']],
  [/abortion/, ['Abortion']],
  [/pregnan|gives birth|childbirth/, ['Pregnancy']],
  [/racis|racial slur|\bn.word\b/, ['Racism']],
  [/homophob|anti.?gay|\bf.slur\b/, ['Homophobia']],
  [/transphob|deadnam/, ['Transphobia']],
  [/overdose|drug|addict/, ['Drug use']],
  [/\bdrunk|alcohol/, ['Alcohol']],
  [/domestic (violence|abuse)/, ['Domestic abuse']],
  [/child abuse|(kid|child)s? (is |are )?(abused|beaten|hit)/, ['Child abuse']],
  [/\b(is|are) abused|abuse/, ['Physical abuse']],
  [/violen|brutali[sz]|slapped|beaten|\bpunch/, ['Violence']],
  [/cheat(s|ing) on|affair|infidelity/, ['Infidelity']],
  [/pandemic|epidemic|\bplague\b|outbreak/, ['Pandemic/Epidemic']],
  [/\bwar\b/, ['War']],
  [/genocide/, ['Genocide']],
  [/enslav|slave/, ['Slavery']],
  [/incest/, ['Incest']],
  [/pedophil|grooming/, ['Pedophilia']],
  [/dementia|alzheimer/, ['Dementia']],
  [/cancer/, ['Cancer']],
  [/eating disorder|anorexi|bulimi/, ['Eating disorder']],
  [/panic attack|anxiety attack/, ['Panic attacks']],
  [/\bptsd\b|flashback/, ['PTSD']],
  [/\bdies\b|\bdie\b|\bdeath\b|\bkilled\b/, ['Death']],
];

const contentByKey = new Map();
for (const [name, aliases] of Object.entries(CONTENT)) for (const alias of [name, ...aliases]) contentByKey.set(keyOf(alias), name);

/**
 * The standard names for one "what's in it" tag. Specific DoesTheDogDie
 * questions ("Someone drowns") are kept too, alongside what they mean.
 */
export function standardContent(raw) {
  const value = tidy(raw);
  if (!keyOf(value) || NOT_CONTENT.test(value.toLowerCase())) return [];
  for (const id of [keyOf(value), keyOf(unqualified(value))]) if (contentByKey.has(id)) return [contentByKey.get(id)];
  const lower = value.toLowerCase();
  const meant = PHRASES.find(([pattern]) => pattern.test(lower))?.[1];
  // A question with no standard name ("A plane crashes") keeps its own words.
  return meant || (value.length > 3 ? [sentence(value.replace(/\?$/, ''))] : []);
}
export const isStandardContent = name => Object.hasOwn(CONTENT, name);

/* ------------------------------------------------------- what it is about */

// facet: genre, theme, setting, audience, form.
const ABOUT = {
  genre: {
    Horror: ['horror tales', 'terror', 'horror fiction', 'horror stories', 'scary'],
    'Science Fiction': ['sci-fi', 'scifi', 'sf', 'science fiction stories'],
    Fantasy: ['fantasia', 'fantasy games', 'fantasy comic books', 'fantasy fiction', 'fantastic fiction'],
    Dystopian: ['dystopia', 'dystopias', 'dystopian fiction'],
    'Post-Apocalyptic': ['regression (civilization)', 'deathlands (imaginary place)', 'post apocalyptic', 'postapocalyptic', 'apocalyptic', 'apocalypse', 'end of the world', 'post-apocalyptic fiction'],
    'Speculative Fiction': ['speculative', 'spec fic'],
    Thriller: ['darkthriller', 'thriller e suspense', 'thriller e suspenses', 'detektive and spannung', 'thrillers', 'suspense', 'thriller and suspense', 'psychological thriller', 'romantic suspense'],
    Mystery: ['women sleuths', 'amateur sleuths', 'private investigators', 'traditional detectives', 'detective and mystery stories', 'mystery fiction', 'detective', 'whodunit', 'police procedural', 'police'],
    Crime: ['crime fiction', 'noir'],
    'Literary Fiction': ['literary', 'literary fiction', 'fiction literary'],
    'Historical Fiction': ['histoire', 'fiction historique', 'historical', 'historical novel'],
    Romance: ['romance fiction', 'love stories', 'man-woman relationships', 'contemporary romance'],
    Romantasy: ['fantasy romance', 'romantic fantasy'],
    'Dark Romance': ['darkromance'],
    Adventure: ['aventure', 'aventura', 'abenteuer', 'azione e avventura', "men's adventure", 'action and adventure', 'action', 'adventure stories', 'action adventure', 'action et aventure', 'action and abenteuer', 'acao e aventura', 'adventure sci-fi'],
    Humor: ['humour', 'comedy', 'humorous', 'funny'],
    Contemporary: ['contemporary fiction', 'contemporanea', 'realistic fiction'],
    Classics: ['classique', 'classic', 'classic literature'],
    Cyberpunk: ['cyber punk'],
    'Space Opera': [],
    'Military Fiction': ['military', 'military science fiction', 'military sci-fi'],
    'Epic Fantasy': ['high fantasy', 'epic', 'epique', 'epico', 'epica', 'epopeyas'],
    'Dark Fantasy': ['fantasia sombria', 'fantasia oscura'],
    'Portal Fantasy': ['isekai', 'portal'],
    Steampunk: [],
    Western: ['westerns'],
    Cozy: ['cozy mystery', 'cozy fantasy'],
    Erotica: ['erotic stories', 'erotic'],
    "Women's Fiction": ['chick lit', 'chicklit', 'domestic fiction'],
    'Hard Science Fiction': ['hard sci-fi', 'hard sf'],
    Utopian: ['utopias', 'utopia'],
    Satire: ['satirical'],
    'Urban Fantasy': ['urban', 'urbain', 'urbana'],
    'Paranormal': ['paranormal fiction', 'paranormal romance', 'paranormale', 'paranormal e urbano'],
    Supernatural: ['occult', 'occult fiction'],
    Gothic: ['gothic fiction', 'southern gothic'],
    'Cosmic Horror': ['lovecraftian', 'cosmic horror'],
    'Weird Fiction': ['weird', 'new weird'],
    'Climate Fiction': ['cli-fi', 'cli fi', 'climate change fiction'],
    Afrofuturism: [],
    'Magical Realism': ['magic realism'],
    LitRPG: ['litrpg', 'gamelit'],
    'Fairy Tales': ['fairy tale', 'fairytales', 'fairy tale retelling', 'retellings'],
    'True Crime': [],
    Memoir: ['memoirs', 'autobiography', 'biography and autobiography'],
    Biography: [],
    Poetry: ['poems'],
    Nonfiction: ['non-fiction', 'non fiction', 'juvenile nonfiction'],
    History: [],
    Philosophy: [],
    Science: ['popular science'],
    'Self-Help': ['self help', 'personal growth'],
  },
  theme: {
    Zombies: ['zombie', 'living dead', 'zombie apocalypse', 'zombie fiction'],
    Vampires: ['vampire'],
    Werewolves: ['werewolf', 'shifters', 'shapeshifters'],
    Aliens: ['extraterrestrial beings', 'life on other planets', 'human-alien encounters', 'alien', 'extraterrestrial', 'first contact', 'alien invasion'],
    Monsters: ['monster', 'creature feature', 'kaiju'],
    Demons: ['demon', 'possession'],
    Ghosts: ['ghost', 'haunting', 'haunted house', 'ghost stories'],
    Witches: ['witch', 'witchcraft'],
    Dragons: ['dragon', 'dragons and mythical creatures', 'drachen and fabelwesen', 'dragons et creatures mythiques', 'dragoes e criaturas miticas'],
    Fae: ['faerie', 'fairies', 'fey'],
    Magic: ['magic system', 'wizards', 'sorcery'],
    Mythology: ['myths', 'myth', 'folklore', 'legends'],
    Survival: ['survival fiction', 'survivalism', 'wilderness survival'],
    'Pandemic': ['plague', 'epidemics', 'epidemic', 'virus', 'virus diseases', 'virus diseases of plants', 'outbreak', 'disease'],
    'Climate Change': ['climate', 'environmental disaster', 'ecological disaster', 'drought', 'famine', 'environment'],
    'Time Travel': [],
    'Artificial Intelligence': ['ai', 'robots', 'robot', 'androids', 'cyborgs'],
    'Virtual Reality': ['vr', 'metaverse', 'simulation'],
    Space: ['space exploration', 'outer space', 'spaceships'],
    'Genetic Engineering': ['genetics', 'cloning', 'clones'],
    'Serial Killers': ['serial killer'],
    Cults: ['cult'],
    Religion: ['christianity', 'christian', 'spirituality', 'faith', 'christian book', 'theology'],
    Politics: ['political', 'political science', 'government'],
    Feminism: ['feminist', 'women', 'women rights', "women's rights", 'gender'],
    Race: ['racism', 'black literature', 'african american', 'african americans', 'black', 'black authors'],
    LGBTQ: ['sapphic', 'gay men', 'mm romance', 'm m romance', 'romance mm', 'bl', "boy's love", 'yaoi', 'lambda literary awards', 'lgbt', 'lgbtqia', 'lgbtqia+', 'queer', 'gay', 'lesbian', 'transgender'],
    Family: ['family and relationships', 'families', 'family life', 'parenting', 'motherhood'],
    Friendship: ['friendship and trust', 'friends'],
    'Found Family': [],
    'Coming of Age': ['coming-of-age', 'bildungsroman', 'growing up'],
    Revenge: ['vengeance'],
    War: ['imaginary wars and battles', 'world war', 'wars', 'war fiction', 'military history'],
    'Slavery': ['slaves', 'enslavement'],
    Colonialism: ['colonization', 'colonisation', 'imperialism'],
    Grief: ['loss', 'mourning'],
    'Mental Health': ['mental illness', 'psychology', 'madness'],
    Medicine: ['medical', 'midwives', 'midwifery', 'doctors', 'nurses'],
    Nature: ['nature in young adult fiction', 'wilderness'],
    Animals: ['animal'],
    Technology: ['technology and engineering', 'computers', 'hackers', 'hacking'],
    Crime: ['murder', 'criminals', 'assassins', 'organized crime'],
    Superheroes: ['superhero'],
    Heist: ['heists'],
    Spies: ['espionage', 'spy', 'spy fiction'],
    Conspiracy: ['conspiracies', 'conspiracy theories'],
    Rebellion: ['revolution', 'resistance', 'uprising'],
    'Enemies to Lovers': [],
    'Friends to Lovers': [],
    'Slow Burn': [],
    'Forced Proximity': [],
    'Fated Mates': [],
    Royalty: ['royals', 'princess', 'prince', 'kings and rulers'],
    'Small Town': ['small towns'],
    'Road Trip': ['journey', 'quest'],
    Isolation: ['isolated', 'lone survivor'],
  },
  setting: {
    'Near Future': [],
    'Far Future': [],
    'Alternate History': ['alternative history'],
    Medieval: ['middle ages'],
    Victorian: ['victorian era'],
    'Post-War': [],
    Urban: ['city', 'cities'],
    Rural: ['countryside', 'farm', 'farming'],
    'Great Britain': ['england', 'uk', 'britain', 'london', 'british'],
    'United States': ['usa', 'america', 'american'],
  },
  audience: {
    'Young Adult': ['teen and young adult', 'ya', 'young adult fiction', 'teen', 'teens', 'fiction for young adults', 'juvenile fiction young adult'],
    'Middle Grade': ['middle-grade'],
    Children: ['juvenile fiction', 'children', "children's", "children's stories", 'kids', 'picture book', 'picture books'],
    'New Adult': [],
  },
  form: {
    'Short Stories': ['short story', 'short stories single author', 'anthologies', 'anthology', 'stories', 'short fiction', 'literary collections', 'collections'],
    Novella: ['novellas'],
    Essays: ['essay'],
    'Light Novel': ['light novels', 'light-novels'],
    Comics: ['comic', 'comics and graphic novels', 'graphic novels', 'graphic novel', 'manga', 'webcomics', 'strips'],
    Series: [],
    'Epistolary': ['letters', 'diary', 'found footage'],
    Drama: ['plays'],
  },
};

// Shelf names, formats and other tags that say nothing about the book.
const JUNK_KEYS = new Set(['fiction', 'general', 'adult', 'novel', 'literature', 'english', 'english fiction', 'fiction in english',
  'fiction general', 'book', 'ebook', 'e book', 'kindle', 'kobo', 'audiobook', 'audio', 'audible', 'libby', 'library', 'owned', 'own',
  'paperback', 'hardcover', 'physical', 'downloaded', 'purchase', 'cataloged', 'need to tag', 'to read', 'tbr', 'read', 'currently reading',
  'standalone', 'series', 'female author', 'male author', 'female protag', 'dual pov', 'single pov', 'mf', 'genre fiction', 'large type book',
  'literature and fiction', 'literature and general reading', 'popular', 'bestseller', 'etc', 'n/a driven', 'a mix driven', 'exact', 'inferred',
  'folder', 'reference', 'spanish', 'french', 'german', 'finnish literature', 'adult fiction', 'nonfiction general', 'fiction and literature',
  'plot driven', 'character driven', 'strong character development', 'weak character development', 'loveable character', 'unloveable character',
  'diverse character', 'not diverse character', 'fast paced', 'medium paced', 'slow paced', 'high', '18+', 'science fiction and fantasy']);
const JUNK = /^(src |claude|have |listened|calibre|goodreads|fantlab|from delicious|kindle import|humble|vpl|cth|round |digitally own|from audible|audible|biblioteca|gap fix|top pick|mediabox|kinder|literaryanalysi|book critic|modern discovery|leggere|did not finish|large print|electronic book|multiple pov|need to)|import$|^\w{1,2}$|\bowned\b|\bepub\b|\bmobi\b|\bpdf\b|\b(1[89]|20)\d\d\b|\d\/\d|^\d/;
// Moods are their own thing, not subjects.
const MOODS = new Set(['adventurous', 'challenging', 'dark', 'emotional', 'funny', 'hopeful', 'informative', 'inspiring', 'lighthearted', 'mysterious', 'reflective', 'relaxing', 'sad', 'tense']);

const aboutByKey = new Map();
const facetOf = new Map();
const aliasesByName = new Map();
for (const [facet, names] of Object.entries(ABOUT)) {
  for (const [name, aliases] of Object.entries(names)) {
    // A name in two facets (Crime, War) belongs to the first.
    if (!facetOf.has(name)) facetOf.set(name, facet);
    aliasesByName.set(name, [...new Set([...(aliasesByName.get(name) || []), ...aliases])]);
    for (const alias of [name, ...aliases]) if (!aboutByKey.has(keyOf(alias))) aboutByKey.set(keyOf(alias), name);
  }
}
// "Science Fiction & Fantasy" is both.
const BOTH = new Map([['crime thriller', ['Crime', 'Thriller']], ['mystery thriller', ['Mystery', 'Thriller']], ['historical romance', ['Historical Fiction', 'Romance']],
  ['romantic comedy', ['Romance', 'Humor']], ['science fantasy', ['Science Fiction', 'Fantasy']], ['novela fantastico terror', ['Horror', 'Fantasy']], ['switzerland fiction', []],['science fiction and fantasy', ['Science Fiction', 'Fantasy']], ['mystery and thriller', ['Mystery', 'Thriller']],
  ['fiction mystery crime and thriller', ['Mystery', 'Crime', 'Thriller']], ['thriller and suspense', ['Thriller']], ['sci fi and fantasy', ['Science Fiction', 'Fantasy']]]);

const isJunk = id => !id || JUNK_KEYS.has(id) || MOODS.has(id) || JUNK.test(id) || id.length > 60 || /[^\p{Script=Latin}\p{N}\s'/&+.-]/u.test(id);
const lookup = id => (BOTH.get(id) || (aboutByKey.has(id) ? [aboutByKey.get(id)] : null));

function aboutPart(part) {
  let id = keyOf(part);
  if (isJunk(id)) return [];
  const found = lookup(id);
  if (found) return found;
  const out = [];
  // "Action & Adventure Fiction for Young Adults", "Nature in Young Adult Fiction".
  if (/\b(young adult|teen|ya)\b/.test(id)) {
    out.push('Young Adult');
    id = id.replace(/\b(fiction )?(for|in) (young adult|teen)s?( fiction)?\b|\b(young adult|teen)s?( fiction)?\b/g, ' ').replace(/^(and|&|,)\s+|\s+(and|&|,)$/g, '').replace(/\s+/g, ' ').trim();
    if (!id) return out;
  } else if (/\bjuvenile\b/.test(id)) {
    out.push('Children');
    id = id.replace(/\bjuvenile( fiction)?\b/g, ' ').trim();
  }
  // "horror fiction", "fiction horror", "zombie stories".
  const bare = id.replace(/^(fiction|literature) /, '').replace(/ (fiction|stories|story|novel|literature|book|theme|themes|fic)$/, '').trim();
  const again = lookup(id) || lookup(bare);
  if (again) return [...out, ...again];
  if (!bare || isJunk(bare)) return out;
  // "Family & Relationships", "War and Peace": known halves only.
  const halves = bare.split(/ and |, /).map(lookup).filter(Boolean).flat();
  if (halves.length && bare.split(/ and |, /).length > 1) return [...out, ...halves];
  return [...out, { other: title(part.replace(/\b(fiction )?(for|in) young adults?( fiction)?/i, '').trim() || part) }];
}

/**
 * The standard "about" names for one genre or tag. Names Kindred has no
 * standard for come back as { other } so they can be kept, but shown apart.
 */
export function standardAbout(raw) {
  const value = tidy(raw);
  if (!value) return [];
  const whole = lookup(keyOf(value));
  if (whole) return whole;
  return value.split(/\s*(?:\/|;|\||--|›|>|:)\s*/).filter(Boolean).flatMap(aboutPart)
    .filter((entry, index, all) => all.findIndex(other => JSON.stringify(other) === JSON.stringify(entry)) === index);
}

export const facetOfName = name => facetOf.get(name) || 'other';

/** Every spelling of a standard name, for asking a source that uses its own. */
export function spellingsOf(name) {
  const content = CONTENT[name];
  const about = aliasesByName.get(name);
  if (!content && !about) return [name];
  return [...new Set([name, ...(content || []), ...(about || [])])];
}

export const ABOUT_NAMES = [...facetOf.keys()];
export const CONTENT_NAMES = Object.keys(CONTENT);
export const FACETS = ['genre', 'theme', 'setting', 'audience', 'form', 'other'];

/* ------------------------------------------------- from a book's own words */

// What a description says outright: "a one-megaton blast", "the infected WILL
// find you", "zombies just got another upgrade". Only plain cues, so a book is
// not tagged for a word in passing.
const TEXT_CUES = [
  ['Post-Apocalyptic', /post.?apocalyp|\bapocalyp|end of the world|world (has )?ended|after the (fall|collapse|bombs?)|nuclear (war|holocaust|winter|apocalypse)|megaton|\bfallout\b|wasteland|eerie wastes|collapse of (civili[sz]ation|society)|civili[sz]ation (has )?(collapsed|crumbled|fallen)|deathlands|out of the ruins|in the ruins of/i],
  ['Pandemic', /pandemic|epidemic|\bplague\b|pestilence|\bvirus\b|outbreak|contagion|new disease|a fever that|infected/i],
  ['Zombies', /zombie|walking dead|the dead (rise|walk|return|come back)|flesh.eating/i],
  ['Dystopian', /dystopi|totalitarian|oppressive (regime|government)|surveillance state|police state/i],
  ['Survival', /\bsurviv(e|al|ing|ors?)\b|stay alive|fight to live/i],
  ['Horror', /\bhorror\b|bram stoker|terrifying|nightmarish/i],
  ['Monsters', /\bmonsters?\b|\bmutated\b|\bmutants?\b/i],
  ['Climate Change', /\bdrought\b|climate change|global warming|rising seas|water (shortage|rationing)|taps? (run|ran|have run) dry|siccit/i],
  ['War', /\bwar.torn\b|\bat war\b|world war|\bbattalion\b|civil war/i],
  ['Military Fiction', /\bbattalion\b|\binfantry\b|\bplatoon\b|\bmarines\b/i],
  ['Road Trip', /\bjourney\b|cross (a |the )?[\w\s,-]{0,30}(country|land|england|america|wasteland)|road trip|trek across/i],
  ['Feminism', /patriarch|feminis|women's rights|women and children|childbirth/i],
  ['Medicine', /midwife|\bdoctor\b|\bnurse\b|\bsurgeon\b/i],
  ['Space', /spaceship|starship|\bgalaxy\b|\bplanets?\b|colony ship/i],
  ['Aliens', /\baliens?\b|extraterrestrial|first contact/i],
  ['Virtual Reality', /metaverse|virtual reality|cyberspace/i],
  ['Artificial Intelligence', /artificial intelligence|\brobots?\b|\bandroids?\b/i],
  ['Cyberpunk', /cyberpunk|hackers?\b/i],
  ['Religion', /\bpreacher\b|religio|\bcults?\b|\bprophet\b/i],
  ['Race', /\bracis|\bracial\b|\bblack girl\b/i],
  ['Coming of Age', /coming.of.age|(thirteen|fourteen|fifteen|sixteen|seventeen).year.old/i],
  ['Isolation', /last (man|woman|person|people) (on earth|alive)|alone in a world|completely alone/i],
  ['Short Stories', /\b(new|short) stories\b|\banthology\b|collection of (short )?stories/i],
  ['Romance', /\blove story\b|falls? in love/i],
  ['Pandemic/Epidemic', /pandemic|epidemic|\bplague\b|pestilence|outbreak/i],
  ['Cannibalism', /cannibal/i],
];

// How a description would put a subject, to search descriptions with: at most two phrases.
const DESCRIBED_AS = {
  'Post-Apocalyptic': ['post-apocalyptic', 'apocalypse'], Pandemic: ['pandemic', 'plague'], Zombies: ['zombies'],
  Dystopian: ['dystopian'], Survival: ['survival', 'survivors'], 'Climate Change': ['climate change', 'drought'],
  'Artificial Intelligence': ['artificial intelligence', 'robots'], 'Virtual Reality': ['virtual reality'], Aliens: ['aliens', 'alien invasion'],
  'Coming of Age': ['coming-of-age'], Isolation: ['last man on earth', 'alone'], Feminism: ['women'], Medicine: ['doctor', 'midwife'],
};
export const describedAs = name => DESCRIBED_AS[name] || [name.toLowerCase()];

/** Standard names a description states outright. */
export function tagsFromText(text = '') {
  // Lists in brackets ("horror (zombies, vampires…)") and quoted titles ("All You Zombies") are mentions, not the book.
  const value = String(text || '').replace(/\([^)]{0,200}\)/g, ' ').replace(/["“][^"”]{0,80}["”]/g, ' ');
  if (value.length < 40) return [];
  return TEXT_CUES.filter(([, cue]) => cue.test(value)).map(([name]) => name);
}

/* ------------------------------------------------------------ one book */

function merge(map, name, source, extra = {}) {
  const id = keyOf(name);
  const entry = map.get(id) || { name, sources: [], ...extra };
  if (!entry.sources.includes(source)) entry.sources.push(source);
  map.set(id, entry);
}

/**
 * A shelf item's tags from every source, in standard names:
 * about: [{ name, facet, sources }], content: [{ name, sources }].
 */
export function bookTags(item = {}) {
  const content = new Map();
  const addContent = (raw, source) => {
    for (const name of standardContent(raw)) {
      merge(content, name, source, { standard: isStandardContent(name), details: [] });
      // What the source said, when it said more than the standard name ("A cat dies").
      const said = sentence(raw);
      const entry = content.get(keyOf(name));
      if (entry.standard && keyOf(said) !== keyOf(name) && !entry.details.includes(said)) entry.details.push(said);
    }
  };
  const notes = item.storygraph?.warnings || {};
  for (const entry of [...(notes.graphic || []), ...(notes.moderate || [])]) addContent(entry.name, 'StoryGraph');
  for (const entry of item.hardcover?.warnings || []) addContent(entry.name, 'Hardcover');
  for (const entry of item.ddd?.yes || []) addContent(entry.name, 'DoesTheDogDie');

  const about = new Map();
  const addAbout = (raw, source) => {
    for (const found of standardAbout(raw)) {
      if (typeof found === 'string') merge(about, found, source, { facet: facetOfName(found) });
      else merge(about, found.other, source, { facet: 'other' });
    }
  };
  for (const tag of item.tags || []) addAbout(tag, 'Book details');
  for (const tag of item.storygraph?.genres || []) addAbout(tag.name || tag, 'StoryGraph');
  for (const tag of item.hardcover?.genres || []) addAbout(tag.name || tag, 'Hardcover');
  for (const tag of item.hardcover?.tags || []) addAbout(tag.name || tag, 'Hardcover');
  // What the book's own description says, for books the sources barely tagged.
  for (const name of tagsFromText(item.description)) {
    if (isStandardContent(name)) merge(content, name, 'Description', { standard: true, details: [] });
    else merge(about, name, 'Description', { facet: facetOfName(name) });
  }

  const order = entry => FACETS.indexOf(entry.facet);
  return {
    about: [...about.values()].sort((a, b) => order(a) - order(b) || b.sources.length - a.sources.length || a.name.localeCompare(b.name)),
    content: [...content.values()].sort((a, b) => b.standard - a.standard || b.sources.length - a.sources.length || a.name.localeCompare(b.name)),
  };
}

/** The standard name a picked topic or subject is now, for picks saved before. */
export const standardPick = raw => {
  const content = contentByKey.get(keyOf(raw));
  if (content) return content;
  const about = lookup(keyOf(raw));
  return about?.[0] || sentence(raw);
};

/* ------------------------------------------------- a search in plain words */

// Everyday words for the standard names, on top of every name and spelling above.
const SAYINGS = {
  about: {
    'Post-Apocalyptic': ['end of world', 'end of the world', 'after the end', 'after the apocalypse', 'world ended', 'world has ended', 'collapse', 'civilization collapse', 'societal collapse', 'wasteland'],
    Dystopian: ['dystopia future', 'oppressive government', 'totalitarian'],
    Horror: ['scary', 'creepy', 'spooky', 'terrifying', 'horror book'],
    'Science Fiction': ['scifi', 'sci fi'],
    Pandemic: ['plague', 'virus', 'disease', 'outbreak', 'pandemic', 'sickness'],
    Zombies: ['zombie', 'walkers'],
    Survival: ['survive', 'surviving', 'survivors', 'survivalist'],
    Aliens: ['alien invasion', 'invasion'],
    'Artificial Intelligence': ['robot', 'robots', 'ai'],
    Space: ['space travel', 'spaceship', 'starship', 'in space'],
    'Climate Change': ['climate', 'drought', 'flood', 'global warming'],
    Feminism: ['women', 'feminist', 'female lead', 'strong women'],
    'Coming of Age': ['growing up', 'teenager'],
    Romance: ['love story', 'romantic', 'love'],
    Thriller: ['thrilling', 'suspenseful', 'page turner'],
    Mystery: ['whodunit', 'detective', 'murder mystery'],
    'Historical Fiction': ['historical', 'history'],
    Medicine: ['doctor', 'nurse', 'midwife', 'hospital'],
    Religion: ['god', 'church', 'cult', 'faith', 'religious'],
    'Found Family': ['found family'],
    Isolation: ['alone', 'lonely', 'loneliness', 'last man', 'last woman', 'last person'],
  },
  content: {
    'Sexual content': ['sexual themes', 'sexual', 'sex', 'sexy', 'steamy', 'spicy', 'smut', 'erotic', 'explicit', 'sex scenes'],
    'Sexual assault': ['rape', 'sexual violence', 'sa'],
    Gore: ['gory', 'gore', 'bloody', 'gruesome', 'splatter'],
    Violence: ['violent', 'brutal'],
    'Animal death': ['animal dies', 'dog dies', 'cat dies', 'pet dies', 'animals die'],
    'Child death': ['kid dies', 'child dies', 'kids die', 'children die'],
    Suicide: ['suicide'],
    Cannibalism: ['cannibals', 'eating people'],
    Torture: ['tortured'],
    'Drug use': ['drugs', 'drug'],
    Cursing: ['swearing', 'profanity', 'bad language'],
  },
  moods: {
    dark: ['dark', 'bleak', 'grim', 'grimdark', 'disturbing', 'gritty', 'creepy'],
    sad: ['sad', 'heartbreaking', 'depressing', 'tearjerker', 'gutting'],
    tense: ['tense', 'gripping', 'intense', 'suspenseful', 'edge of my seat'],
    hopeful: ['hopeful', 'uplifting', 'optimistic', 'hope'],
    funny: ['funny', 'hilarious', 'humorous', 'witty'],
    lighthearted: ['lighthearted', 'light', 'cozy', 'fun', 'feel good'],
    emotional: ['emotional', 'moving', 'touching'],
    reflective: ['reflective', 'thoughtful', 'thought provoking', 'philosophical'],
    adventurous: ['adventurous', 'action packed', 'exciting'],
    mysterious: ['mysterious', 'eerie', 'atmospheric'],
    challenging: ['challenging', 'dense', 'difficult'],
    inspiring: ['inspiring', 'inspirational'],
    informative: ['informative', 'educational'],
    relaxing: ['relaxing', 'calm', 'cosy', 'comforting'],
  },
  paces: { fast: ['fast', 'fast paced', 'quick paced', 'pacy', 'unputdownable'], slow: ['slow', 'slow paced', 'slow burning'], medium: ['medium paced'] },
  lengths: { short: ['short', 'quick read', 'quick', 'short read', 'under 300 pages', 'novella', 'not too long'], long: ['long', 'doorstopper', 'chunky', 'epic length', 'big book'] },
};
const STOP = new Set(['a', 'an', 'the', 'book', 'books', 'novel', 'novels', 'story', 'stories', 'with', 'about', 'that', 'has', 'have', 'having',
  'lots', 'lot', 'of', 'some', 'me', 'find', 'i', 'want', 'wanna', 'like', 'something', 'anything', 'where', 'set', 'in', 'and', 'or', 'but',
  'is', 'are', 'it', 'its', 'please', 'show', 'give', 'any', 'kind', 'sort', 'type', 'feel', 'feeling', 'read', 'to', 'for', 'theme', 'themes',
  'involving', 'featuring', 'includes', 'including', 'plenty', 'heavy', 'on', 'very', 'really', 'more', 'much', 'bit', 'little', 'kinda', 'ish', 'good', 'great']);
const NEGATE = /^(no|not|without|avoid|avoiding|minus|zero|skip|nothing|never|free|exclude|excluding|don't|dont|nope)$/;

let phrases = null;
function phraseBook() {
  if (phrases) return phrases;
  phrases = new Map();
  const put = (text, entry) => { const id = keyOf(text); if (id && !phrases.has(id)) phrases.set(id, entry); };
  // Everyday words first, then every standard name and spelling.
  for (const [kind, names] of Object.entries(SAYINGS)) for (const [name, words] of Object.entries(names)) for (const word of [name, ...words]) put(word, { kind, name });
  for (const [facet, names] of Object.entries(ABOUT)) for (const [name, aliases] of Object.entries(names)) for (const word of [name, ...aliases]) put(word, { kind: 'about', name, facet });
  for (const [name, aliases] of Object.entries(CONTENT)) for (const word of [name, ...aliases]) put(word, { kind: 'content', name });
  return phrases;
}

/**
 * Reads a search in plain words, such as "end of the world book with sexual
 * themes, no gore, short", into Kindred's filters: about (subjects), with and
 * without (what's in it), moods, paces, length, and the words it did not know.
 * "like <title>" asks for books like that one. `understood` says how each
 * phrase was read, in order.
 */
export function parseQuery(text) {
  const out = { about: [], with: [], without: [], moods: [], paces: [], length: '', like: '', rest: [], understood: [] };
  let query = String(text || '').trim();
  const like = /\b(?:like|similar to|in the vein of|reminds? me of)\s+["“]?([^,"”;]+?)["”]?\s*(?:,|;|$|\bbut\b|\bwith\b|\bwithout\b)/i.exec(query);
  if (like && !/^(a|an|the)?\s*(book|books|something|that|this)\b/i.test(like[1].trim())) {
    out.like = like[1].trim();
    out.understood.push({ text: like[0].replace(/[,;]$/, '').trim(), as: `Like ${out.like}`, kind: 'like' });
    query = query.replace(like[0], ' , ');
  }
  const book = phraseBook();
  const add = (list, name) => { if (!list.includes(name)) list.push(name); };
  // Pieces between commas and joining words; a "no" or "without" holds until the next one.
  const pieces = query.toLowerCase().replace(/[’']/g, "'").split(/\s*(?:[,;.!?]|\bbut\b|\band\b|\bwith\b|\bthat has\b|\bplus\b)\s*/);
  for (const piece of pieces) {
    const words = keyOf(piece).split(' ').filter(Boolean);
    let negative = false;
    let index = 0;
    while (index < words.length) {
      if (NEGATE.test(words[index])) { negative = true; index += 1; continue; }
      let match = null;
      for (let size = Math.min(5, words.length - index); size > 0 && !match; size -= 1) {
        const span = words.slice(index, index + size).join(' ');
        const found = book.get(span);
        if (found && !(size === 1 && STOP.has(span))) match = { found, size, span };
      }
      if (!match) {
        if (!STOP.has(words[index]) && words[index].length > 2) out.rest.push(words[index]);
        index += 1;
        continue;
      }
      const { found, size, span } = match;
      index += size;
      let { kind, name } = found;
      // "no war": a topic to keep out; "war": a subject.
      if (negative && kind === 'about' && contentByKey.has(keyOf(name))) { kind = 'content'; name = contentByKey.get(keyOf(name)); }
      if (negative && kind === 'about') { add(out.without, name); out.understood.push({ text: `no ${span}`, as: `not about ${name}`, kind: 'without' }); continue; }
      if (kind === 'content') {
        add(negative ? out.without : out.with, name);
        out.understood.push({ text: negative ? `no ${span}` : span, as: negative ? `no ${name.toLowerCase()}` : name, kind: negative ? 'without' : 'with' });
      } else if (kind === 'about') {
        add(out.about, name);
        out.understood.push({ text: span, as: name, kind: 'about' });
      } else if (kind === 'moods') {
        add(out.moods, name);
        out.understood.push({ text: span, as: `${name} mood`, kind: 'mood' });
      } else if (kind === 'paces') {
        add(out.paces, name);
        out.understood.push({ text: span, as: `${name}-paced`, kind: 'pace' });
      } else if (kind === 'lengths') {
        out.length = name;
        out.understood.push({ text: span, as: name === 'short' ? 'under 300 pages' : '500 pages or more', kind: 'length' });
      }
    }
  }
  // "without" may also have said what is about: a subject ruled out stays a topic to keep out.
  out.rest = [...new Set(out.rest)];
  return out;
}

// A subject a book's "what's in it" also shows: a plague book noted for its pandemic is about one.
const SAME = { Pandemic: 'Pandemic/Epidemic', War: 'War', Religion: 'Religion', Slavery: 'Slavery', Grief: 'Grief', 'Mental Health': 'Mental illness', Colonialism: 'Colonisation', Cults: 'Religion' };
/** How well a book's standard tags fit a parsed search: { fits, score, missing, clash }. */
export function fitOf(tags, parsed, { moods = [], pages = 0 } = {}) {
  const content = new Set(tags.content.map(entry => entry.name));
  const about = new Set([...tags.about.map(entry => entry.name), ...Object.keys(SAME).filter(name => content.has(SAME[name]))]);
  const own = new Set(moods);
  const missing = [];
  let score = 0;
  for (const name of parsed.about) { if (about.has(name)) score += 2; else missing.push(name); }
  for (const name of parsed.with) { if (content.has(name)) score += 2; else missing.push(name); }
  for (const mood of parsed.moods) { if (own.has(mood)) score += 1; else missing.push(mood); }
  const clash = parsed.without.filter(name => content.has(name) || about.has(name));
  if (parsed.length && pages) { if ((parsed.length === 'short' && pages < 300) || (parsed.length === 'long' && pages >= 500)) score += 1; else missing.push(parsed.length); }
  return { fits: !clash.length && !missing.length, score: clash.length ? -1 : score, missing, clash };
}
