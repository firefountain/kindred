// What a book is about, read from its description, for the many books whose tags
// stop at "Horror". Each theme also gathers the different ways libraries write
// it: "Epidemics" and "Virus diseases" are both plague.
// [name, how it is written, Open Library headings to search for]
// ponytail: a hand-picked English list; add a line when a kind of book is missing.
const THEMES = [
  ['Star Wars', /star wars/, ['star wars']],
  ['Star Trek', /star trek/, ['star trek']],
  ['Warhammer', /warhammer/, ['warhammer']],
  ['zombies', /\bzombies?\b|\bundead\b|living dead|walking dead/, ['zombies']],
  ['post-apocalyptic', /apocalyp|end of the world|end of civili[sz]ation|collapse of (society|civili[sz]ation)|regression \(civili[sz]ation\)|nuclear (war|holocaust|winter)\b/, ['end of the world', 'apocalyptic', 'regression (civilization)']],
  ['plague', /\bplagues?\b|pandemic|epidemic|pestilence|\bvirus(es)?\b|\binfected\b|contagio|outbreak/, ['epidemics', 'plague', 'virus diseases']],
  ['famine', /\bfamines?\b|starvation|food shortage|crop failure/, ['famines']],
  ['survival', /\bsurviv(al|alists?|alism|ors?)\b/, ['survival']],
  ['dystopia', /dystopi|totalitarian|surveillance state/, ['dystopias']],
  ['climate disaster', /climate (change|crisis|collapse|fiction)|global warming|rising seas|natural disasters/, ['climatic changes', 'natural disasters']],
  ['vampires', /vampir/, ['vampires']],
  ['werewolves', /werewol|shapeshift|shape-shift/, ['werewolves', 'shapeshifting']],
  ['ghosts', /\bghosts?\b|haunted (house|hotel|mansion)|poltergeist/, ['ghosts', 'haunted houses']],
  ['demons', /\bdemon(s|ic)?\b|exorcis|demoniac|possessed by/, ['demonology', 'demoniac possession']],
  ['witches', /\bwitch(es|craft)?\b/, ['witches']],
  ['cosmic horror', /cosmic horror|lovecraft|cthulhu|eldritch/, ['cthulhu']],
  ['monsters', /\bmonsters?\b/, ['monsters']],
  ['cannibals', /cannibal/, ['cannibalism']],
  ['serial killers', /serial (killer|murder)/, ['serial murderers']],
  ['murder', /\bmurder(s|ed|ers?)?\b|\bkillers?\b|\bdetectives?\b|homicide|whodunn?it|private investigat/, ['murder', 'detectives']],
  ['spies', /\bsp(y|ies)\b|espionage|secret agents?|double agent/, ['spies', 'espionage']],
  ['thieves and cons', /\bthie(f|ves|very|ving)\b|\bheists?\b|con (artist|man|men)\b|confidence (trick|game)|swindl|robbers|gangsters/, ['thieves', 'swindlers and swindling', 'robbers and outlaws']],
  ['assassins', /assassin/, ['assassins']],
  ['pirates', /\bpirates?\b/, ['pirates']],
  ['dragons', /\bdragons?\b/, ['dragons']],
  ['magic', /\bmagic(al|ians?)?\b|\bwizards?\b|sorcer/, ['magic', 'wizards']],
  ['fairies', /\bfaer(y|ies?)\b|\bfair(y|ies)\b|\bfae\b/, ['fairies']],
  ['kings and courts', /\bthrones?\b|\bkings and rulers\b|court intrigue|\bheirs? to\b/, ['kings and rulers']],
  ['mythology', /mytholog|greek gods|norse gods/, ['mythology']],
  ['time travel', /time.travel|time machine|time loop/, ['time travel']],
  ['parallel worlds', /parallel (world|universe)|alternate (world|universe|realit)|multiverse/, ['parallel universes']],
  ['alternative history', /alternat(e|ive) histor/, ['alternative histories']],
  ['first contact', /first contact|human-alien encounters|\baliens?\b|extraterrestrial/, ['human-alien encounters', 'extraterrestrial beings']],
  ['space war', /(space|interstellar|galactic|interplanetary) (war|warfare|fleet|battle)|starfighter|space ?marines?/, ['space warfare', 'interstellar war']],
  ['space travel', /astronauts?|spaceships?|starships?|interstellar (voyages|travel|mission)|space (flight|travel|station|mission|ships)/, ['astronauts', 'interstellar travel', 'space flight']],
  ['mars', /\bmars\b|\bmartians?\b/, ['mars (planet)']],
  ['artificial intelligence', /artificial intelligence|\bai\b|sentient machine/, ['artificial intelligence']],
  ['robots', /\brobots?\b|\bandroids?\b|cyborg/, ['robots', 'androids']],
  ['cyberpunk', /cyberpunk|cyberspace|\bhackers?\b|virtual reality/, ['cyberpunk', 'hackers', 'virtual reality']],
  ['genetic engineering', /genetic(ally)? (engineer|modif)|\bclon(es?|ing)\b/, ['genetic engineering', 'cloning']],
  ['superheroes', /superhero|superpower/, ['superheroes']],
  ['second world war', /world war (ii|two)\b|second world war|world war, 1939|\bnazis?\b|holocaust\b(?! of)/, ['world war, 1939-1945']],
  ['first world war', /world war (i|one)\b|first world war|world war, 1914/, ['world war, 1914-1918']],
  ['ancient rome', /ancient rome|roman (empire|legion)/, ['rome']],
  ['vikings', /\bvikings?\b/, ['vikings']],
  ['samurai and shoguns', /samurai|shogun/, ['samurai']],
  ['cowboys', /\bcowboys?\b|\bwestern stories\b|gunslinger/, ['western stories', 'cowboys']],
  ['slavery', /\bslaver?y\b|enslaved/, ['slavery']],
  ['prison', /\bprison(s|ers)?\b/, ['prisons', 'prisoners']],
  ['shipwrecks and islands', /shipwreck|castaway|desert(ed)? island/, ['shipwrecks', 'castaways']],
  ['submarines', /submarines?\b/, ['submarines']],
  ['boarding school', /boarding schools?\b/, ['boarding schools']],
  ['amnesia', /amnesia|memory (loss|disorders)|lost (his|her|their) memory/, ['amnesia']],
];

// Nearly every thriller is about surviving something, so this only backs up another theme.
export const SUPPORTING = 'survival';
export const themeOf = topic => THEMES.find(([, pattern]) => pattern.test(topic))?.[0];
export const headingsFor = names => THEMES.filter(([name]) => names.includes(name)).flatMap(([, , headings]) => headings);

/**
 * Themes in a description, each with how much it counts. What a book is about is
 * said early or more than once; anything else is a passing mention, worth half.
 */
export function themesIn(text) {
  const plain = String(text || '').replace(/<[^>]+>/g, ' ').trim().toLowerCase();
  return new Map(THEMES.flatMap(([name, pattern]) => {
    const times = plain.match(new RegExp(pattern, 'g'))?.length || 0;
    return times ? [[name, name !== SUPPORTING && (times > 1 || plain.search(pattern) < 200) ? 1 : 0.5]] : [];
  }));
}
