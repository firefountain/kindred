<script setup>
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { Search } from 'lucide-vue-next';
import { KBookCover, KButton, KEmptyState } from '@kindred/ui';
import { authorsLine, ago, formatBytes, plural } from '../library/books.js';
import { moodsOf, topicName, topicSources } from '../library/storygraph.js';
import { bookTags, fitOf, parseQuery, standardAbout, standardContent } from '@kindred/tags';
import { askHardcover, discoverOnHardcover, getHardcoverSubjects, getSourcesStatus, likeOnHardcover, matchOnHardcover } from '../api/sources.js';
import { discoverOnStoryGraph, getContentNotes, getPopular, getStoryGraphMoods, getStoryGraphShelfStatus, peekStoryGraph, wantBookOnStoryGraph, wantOnStoryGraph } from '../api/storygraph.js';

const props = defineProps({ shelfItems: { type: Array, required: true }, find: { type: String, default: '' }, like: { type: String, default: '' } });
// `arrived` fires once a download has landed, so the shelf can be reloaded.
const emit = defineEmits(['arrived', 'settings', 'open']);

const status = ref({ configured: false, keyConfigured: false, reachable: false });
// Coming back to the Store shows the last search again; the server has it saved.
const LAST_SEARCH = 'kindred-store-search';
const query = ref(props.find || sessionStorage.getItem(LAST_SEARCH) || '');
const KINDS = [['all', 'Everything'], ['books', 'Books'], ['comics', 'Comics']];
const kind = ref((!props.find && sessionStorage.getItem(`${LAST_SEARCH}-kind`)) || 'all');
const found = ref('all'); // the kind the results on screen are for
const kept = ref(null); // set when the results are saved ones
const searching = ref(false);
const source = ref('');
const results = ref([]);
const message = ref('');
const downloads = ref([]);
const tracked = ref({});
const publications = ref([]);
const printEditions = ref([]);
const telegram = ref({ configured: false, channels: [] });
const channelInput = ref('');
const scanning = ref(false);
const telegramHits = ref([]);
const printDate = ref(new Date().toISOString().slice(0, 10));
const deepbrid = ref({ configured: false });
const usenetQuery = ref('');
const usenetResults = ref([]);
const usenetJobs = ref([]);
const usenetBusy = ref(false);
const building = ref('');
let poller = null;

// StoryGraph: what the searched book is like, and finding books by mood.
const mode = ref('search');
const peek = ref(null);
const sgReady = ref(false);
const sgChoices = ref({ moods: [], paces: [], genres: [] });
const wantMoods = ref([]);
const topicPicks = ref({});
const topicAny = ref(false);
// With a Hardcover key, searches without a pace go to Hardcover: it filters by
// what is in a book itself. Pace is StoryGraph's alone.
const hcReady = ref(false);
const viaHardcover = ref(false);
// Hardcover only: start from a book you liked, words about the book, subjects, and the order.
const likeItem = ref('');
const likeTitle = ref('');
const about = ref('');
const subjects = ref([]);
const subjectsAny = ref(false);
const subjectInput = ref('');
const subjectList = ref([]);
const sortBy = ref('for-you');
const SORTS = [['for-you', 'Best for you'], ['gems', 'Hidden gems'], ['popular', 'Most read']];
const softMoods = ref(false);
const likeChoices = computed(() => {
  const seen = new Set();
  return props.shelfItems.filter(item => (item.type || 'book') === 'book' && !seen.has(item.title) && seen.add(item.title))
    .sort((a, b) => a.title.localeCompare(b.title));
});
const shelfSubjects = computed(() => subjectList.value.filter(subject => subject.shelf).slice(0, 14));
function addSubject(name = subjectInput.value) {
  const value = String(name || '').trim();
  if (value && !subjects.value.some(entry => entry.toLowerCase() === value.toLowerCase())) subjects.value = [...subjects.value, value];
  subjectInput.value = '';
}
const dropSubject = name => { subjects.value = subjects.value.filter(entry => entry !== name); };
const flipSubject = name => (subjects.value.includes(name) ? dropSubject(name) : addSubject(name));
const wantPaces = ref([]);
const wantGenre = ref('');
const moodResults = ref([]);
const moodBusy = ref(false);
const moodProblem = ref('');
const toRead = ref([]);
const wanted = ref({});
const wantLength = ref('');
const wantType = ref('');
const skipSeries = ref(false);
const skipToRead = ref(false);
const anyFilter = computed(() => wantMoods.value.length || wantPaces.value.length || wantGenre.value || wantLength.value || wantType.value || Object.keys(topicPicks.value).length
  || likeItem.value || about.value.trim() || subjects.value.length);
// Before any search: what is popular on StoryGraph this week, in your moods' order.
const popular = ref([]);
const popularBusy = ref(false);
async function loadPopular() {
  if (popular.value.length || popularBusy.value) return;
  popularBusy.value = true;
  try { const { books } = await getPopular(); await vetWithHardcover(books); popular.value = books; } catch { /* optional */ } finally { popularBusy.value = false; }
}
watch(() => mode.value, value => { if (value === 'mood') loadPopular(); });
const sgBooks = computed(() => (moodResults.value.length ? moodResults.value : popular.value));

// What's in each book: looked up on StoryGraph a few at a time, as results arrive.
const notes = ref({});
// One run at a time; it keeps going while new books arrive, and callers can wait on it.
let notesJob = null;
function loadNotes() {
  notesJob ||= (async () => {
    for (;;) {
      const missing = sgBooks.value.map(book => book.id).filter(id => !(id in notes.value)).slice(0, 6);
      if (!missing.length) break;
      const answer = await getContentNotes(missing).catch(() => ({ notes: {} }));
      notes.value = { ...notes.value, ...Object.fromEntries(missing.map(id => [id, standardNotes(answer.notes[id])])) };
    }
  })().finally(() => { notesJob = null; });
  return notesJob;
}
watch(() => sgBooks.value.map(book => book.id).join(), loadNotes);
const topicsIn = id => [...new Set([...(notes.value[id]?.lot || []), ...(notes.value[id]?.some || [])])];
// Every source's topics in the standard names; "some" leaves out what is already in "a lot".
function standardNotes(entry) {
  if (!entry) return null;
  const names = list => [...new Set((list || []).flatMap(raw => standardContent(raw)))];
  const lot = names(entry.lot);
  return { ...entry, lot, some: names(entry.some).filter(name => !lot.includes(name)) };
}
// Hardcover knows what is in most books: one request for a whole page, instead
// of asking StoryGraph book by book. Books it has nothing on are left to StoryGraph.
async function vetWithHardcover(books) {
  if (!hcReady.value || !books.length) return;
  const fresh = books.filter(book => !(book.id in notes.value));
  if (!fresh.length) return;
  try {
    const { books: found } = await matchOnHardcover(fresh);
    const known = {};
    fresh.forEach((book, index) => { if (found[index]?.warnings?.length) known[book.id] = standardNotes({ lot: found[index].warnings, some: [], from: 'Hardcover' }); });
    notes.value = { ...notes.value, ...known };
  } catch { /* StoryGraph is asked instead */ }
}
// Each topic goes off, then "with", then "without", like the shelf.
// (topicPicks is declared near the top: anyFilter reads it.)
// Topics in these results first, then the ones from your shelf, so you can rule
// something out before a book with it turns up.
const TOPICS_SHOWN = 16;
const allTopics = ref(false);
const topicCounts = computed(() => {
  const counts = {};
  for (const book of sgBooks.value) for (const topic of topicsIn(book.id)) counts[topic] = (counts[topic] || 0) + 1;
  return counts;
});
const topicFind = ref('');
const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });
// Your picks first, then A to Z: the most common ones, or all, or what you typed.
const topicChoices = computed(() => {
  const counts = topicCounts.value;
  const shelf = {};
  for (const item of props.shelfItems) for (const { name, standard } of topicSources(item)) if (standard) shelf[name] = (shelf[name] || 0) + 1;
  const every = [...new Set([...Object.keys(counts), ...Object.keys(shelf)])];
  const picked = Object.keys(topicPicks.value).sort(byName);
  const find = topicFind.value.trim().toLowerCase();
  let rest = every.filter(topic => !picked.includes(topic));
  if (find) rest = rest.filter(topic => topic.toLowerCase().includes(find));
  else if (!allTopics.value) rest = rest.sort((a, b) => (counts[b] || 0) - (counts[a] || 0) || (shelf[b] || 0) - (shelf[a] || 0)).slice(0, TOPICS_SHOWN);
  return { picked, list: rest.sort(byName), total: every.length };
});
// Long lists on a result open with "+N more".
const openNotes = ref({});
function cycleTopic(topic) {
  const next = { ...topicPicks.value };
  if (!next[topic]) next[topic] = 'with';
  else if (next[topic] === 'with') next[topic] = 'without';
  else delete next[topic];
  topicPicks.value = next;
}
const topicLabel = topic => (topicPicks.value[topic] === 'without' ? `no ${topic.toLowerCase()}` : topic.toLowerCase());
// With topics picked, a book shows once its notes say it fits. "Without" always
// means none of them; "with" means all of them, or any one with the switch.
const fitsTopics = book => {
  const picks = Object.entries(topicPicks.value);
  if (!picks.length) return true;
  if (!notes.value[book.id]) return false;
  const own = new Set([...topicsIn(book.id), ...(book.tags || []).map(topicName)].map(topic => topic.toLowerCase()));
  // Picks saved before the standard names count by their standard name.
  const withs = picks.filter(([, how]) => how === 'with').map(([topic]) => topicName(topic).toLowerCase());
  const withouts = picks.filter(([, how]) => how === 'without').map(([topic]) => topicName(topic).toLowerCase());
  if (withouts.some(topic => own.has(topic))) return false;
  if (!withs.length) return true;
  return topicAny.value ? withs.some(topic => own.has(topic)) : withs.every(topic => own.has(topic));
};
const showHidden = ref(false);
const listed = computed(() => (showHidden.value ? sgBooks.value : sgBooks.value.filter(fitsTopics)));
const hiddenByTopics = computed(() => sgBooks.value.filter(book => book.id in notes.value && !fitsTopics(book)).length);
const matching = computed(() => sgBooks.value.filter(fitsTopics).length);
// Why a book is out: the "with" topics it lacks and the "without" topics it has.
const whyHidden = book => {
  if (!notes.value[book.id]) return book.id in notes.value ? 'Hidden: no source has topics for it' : 'Still checking what’s in it';
  const own = new Set(topicsIn(book.id).map(topic => topic.toLowerCase()));
  const reasons = Object.entries(topicPicks.value)
    .filter(([topic, how]) => (how === 'with' ? !own.has(topic.toLowerCase()) : own.has(topic.toLowerCase())))
    .map(([topic, how]) => (how === 'with' ? `no ${topic.toLowerCase()}` : `has ${topic.toLowerCase()}`));
  return `Hidden: ${reasons.join(', ')}`;
};
const lists = { wantMoods, wantPaces };
// Takes the ref's name: refs passed from the template arrive already unwrapped.
const flip = (name, value) => { const list = lists[name]; list.value = list.value.includes(value) ? list.value.filter(entry => entry !== value) : [...list.value, value]; };
async function loadStoryGraph() {
  getSourcesStatus().then(status => {
    hcReady.value = status.hardcover;
    if (status.hardcover) getHardcoverSubjects().then(answer => { subjectList.value = answer.subjects; }).catch(() => {});
  }).catch(() => {});
  try {
    const status = await getStoryGraphShelfStatus();
    sgReady.value = status.configured;
    toRead.value = status.sync?.lists?.['to-read'] || [];
    if (status.configured) sgChoices.value = await getStoryGraphMoods();
  } catch { sgReady.value = false; }
}
// One page at a time: StoryGraph's pages are large and slow.
const moodPage = ref(1);
const moreBusy = ref(false);
const moodEnd = ref(false);
// StoryGraph cannot search by what is in a book, so with topics picked this pages
// through its mood results and checks each book, until enough of them fit.
const WANT_MATCHES = 10;
const MAX_PAGES = 8;
const scan = ref(null);
// A result's genres and tags in the standard names, not the sources' shelf names.
const aboutTags = book => [...new Set([...(book.genres || []), ...(book.tags || [])].flatMap(tag => standardAbout(tag)).filter(found => typeof found === 'string'))]
  .filter(name => !/^(Fiction|Nonfiction)$/.test(name)).slice(0, 4);
// Describe it: a search in plain words, read into the filters below and run.
const describe = ref('');
const asked = ref(null); // what the last description was read as
const loosened = ref(false);
async function ask() {
  const parsed = parseQuery(describe.value);
  asked.value = parsed;
  loosened.value = false;
  refineOpen.value = false;
  const shelfLike = parsed.like && likeChoices.value.find(item => item.title.toLowerCase().includes(parsed.like.toLowerCase()));
  wantMoods.value = parsed.moods.filter(mood => !sgChoices.value.moods.length || sgChoices.value.moods.includes(mood));
  // Pace is StoryGraph's alone and makes the search slow there; with Hardcover it only ranks.
  wantPaces.value = hcReady.value ? [] : parsed.paces;
  wantLength.value = parsed.length;
  wantGenre.value = '';
  subjects.value = parsed.about;
  subjectsAny.value = false;
  topicPicks.value = Object.fromEntries([...parsed.with.map(name => [name, 'with']), ...parsed.without.map(name => [name, 'without'])]);
  topicAny.value = false;
  likeItem.value = shelfLike ? shelfLike.id : '';
  // Words it knew no tag for, or a book not on the shelf, are searched as words.
  about.value = [...(parsed.like && !shelfLike ? [parsed.like] : []), ...(parsed.about.length || parsed.with.length || parsed.moods.length ? [] : parsed.rest)].join(' ');
  // With Hardcover, the server does the whole search: tags, then descriptions, each book checked.
  if (hcReady.value && !shelfLike) return askOnHardcover();
  if (!anyFilter.value) { moodProblem.value = 'Kindred could not tell what to look for. Try words like “end of the world”, “dark”, “no gore”, “short”.'; return; }
  await findByMood();
  // Nothing has all of it: any of the subjects and topics instead, best fits first.
  if (hcReady.value && !moodResults.value.length && !likeItem.value && (parsed.about.length + parsed.with.length > 1)) {
    subjectsAny.value = parsed.about.length > 1;
    topicAny.value = parsed.with.length > 1;
    loosened.value = true;
    moodProblem.value = '';
    await findByMood();
  }
}
const UNDERSTOOD_CLASS = { without: 'without', like: 'like' };
const refineOpen = ref(true);
const askSources = ref('');
const talpa = ref(null); // LibraryThing's Talpa: on, searches left today, and any trouble
const sourcesOf = book => book.sources?.length ? book.sources : [book.fromHardcover ? 'Hardcover' : 'StoryGraph'];
async function askOnHardcover() {
  if (moodBusy.value) return;
  moodBusy.value = true;
  moodProblem.value = '';
  showHidden.value = false;
  try {
    const answer = await askHardcover(describe.value, sortBy.value);
    asked.value = answer.parsed;
    loosened.value = answer.loosened;
    notes.value = { ...notes.value, ...Object.fromEntries(answer.books.map(book => [book.id, standardNotes({ lot: book.warnings, some: [], from: 'Hardcover' })])) };
    moodResults.value = answer.books.map(book => ({ ...book, fromHardcover: true }));
    // The topics were checked on the server, descriptions included; the list shows them all.
    topicPicks.value = {};
    viaHardcover.value = true;
    hcFound.value = answer.found;
    askSources.value = Object.entries(answer.sources || {}).filter(([, count]) => count).map(([name, count]) => `${count} from ${name}`).join(', ');
    talpa.value = answer.talpa || null;
    moodPage.value = 1;
    moodEnd.value = true;
    if (!answer.books.length) moodProblem.value = 'Nothing on Hardcover, Open Library or StoryGraph fits that. Try fewer things, or other words.';
  } catch (error) { moodProblem.value = error.message; moodResults.value = []; }
  finally { moodBusy.value = false; }
}
async function findByMood(more = false) {
  if (moodBusy.value || moreBusy.value || !anyFilter.value) return;
  const busy = more ? moreBusy : moodBusy;
  busy.value = true;
  moodProblem.value = '';
  showHidden.value = false;
  const topics = Object.keys(topicPicks.value).length > 0;
  if (hcReady.value && (likeItem.value || !wantPaces.value.length)) return findOnHardcover(more, busy);
  viaHardcover.value = false;
  const target = (more ? matching.value : 0) + WANT_MATCHES;
  let page = more ? moodPage.value + 1 : 1;
  let first = !more;
  try {
    for (let pages = 1; ; pages += 1, page += 1) {
      const { books } = await discoverOnStoryGraph({ moods: wantMoods.value, paces: wantPaces.value, genres: wantGenre.value ? [wantGenre.value] : [], page, length: wantLength.value, type: wantType.value, skipSeries: skipSeries.value, skipToRead: skipToRead.value });
      const seen = new Set(first ? [] : moodResults.value.map(book => book.id));
      const fresh = books.filter(book => !seen.has(book.id));
      await vetWithHardcover(fresh);
      moodResults.value = first ? fresh : [...moodResults.value, ...fresh];
      first = false;
      moodPage.value = page;
      moodEnd.value = !books.length;
      if (!topics || moodEnd.value) break;
      scan.value = { stop: scan.value?.stop || false };
      await loadNotes();
      if (matching.value >= target || pages >= MAX_PAGES || scan.value.stop) break;
    }
    if (!moodResults.value.length) moodProblem.value = 'StoryGraph has nothing with all of those. Try fewer moods.';
    else if (topics && !matching.value) moodProblem.value = `None of the ${moodResults.value.length} books checked fit those topics.${moodEnd.value ? '' : ' Look further, or try fewer topics.'}`;
  } catch (error) { moodProblem.value = error.message; if (!more) moodResults.value = []; }
  finally { busy.value = false; scan.value = null; }
}
// Hardcover does the whole search: moods, genre, length and topics at once.
const hcFound = ref(0);
async function findOnHardcover(more, busy) {
  const page = more ? moodPage.value + 1 : 1;
  const picks = Object.entries(topicPicks.value);
  softMoods.value = false;
  if (likeItem.value) return findLike(busy);
  try {
    const { books, found, more: hasMore, soft } = await discoverOnHardcover({
      about: about.value.trim(),
      subjects: subjects.value,
      subjectsAny: subjectsAny.value,
      sort: sortBy.value,
      moods: wantMoods.value,
      genres: [wantGenre.value, wantType.value === 'nonfiction' ? 'Nonfiction' : ''].filter(Boolean),
      with: picks.filter(([, how]) => how === 'with').map(([topic]) => topic),
      without: picks.filter(([, how]) => how === 'without').map(([topic]) => topic),
      any: topicAny.value,
      length: wantLength.value,
      page,
    });
    const owned = new Set(toRead.value.map(book => simpleTitle(book.title)));
    const shown = books.filter(book => (!skipSeries.value || !book.series) && (!skipToRead.value || !owned.has(simpleTitle(book.title))));
    notes.value = { ...notes.value, ...Object.fromEntries(shown.map(book => [book.id, standardNotes({ lot: book.warnings, some: [], from: 'Hardcover' })])) };
    const seen = new Set(more ? moodResults.value.map(book => book.id) : []);
    const fresh = shown.filter(book => !seen.has(book.id)).map(book => ({ ...book, fromHardcover: true }));
    moodResults.value = more ? [...moodResults.value, ...fresh] : fresh;
    viaHardcover.value = true;
    hcFound.value = found;
    moodPage.value = page;
    moodEnd.value = !hasMore;
    softMoods.value = Boolean(soft);
    if (!moodResults.value.length) moodProblem.value = found ? 'Everything found was left out by the series or To-Read switches.' : 'Nothing on Hardcover has all of those. Try fewer moods or topics, or switch “Books with” to any.';
  } catch (error) { moodProblem.value = error.message; if (!more) moodResults.value = []; }
  finally { busy.value = false; }
}
// Books like one on your shelf; moods and topics picked still filter them here.
async function findLike(busy) {
  try {
    const { books, title } = await likeOnHardcover(likeItem.value, sortBy.value);
    likeTitle.value = title;
    const asked = wantMoods.value;
    const fits = book => (!asked.length || asked.every(mood => book.moods.includes(mood)))
      && (!wantLength.value || (book.pages && (wantLength.value === 'short' ? book.pages < 300 : wantLength.value === 'mid' ? book.pages < 500 : book.pages >= 500)));
    const shown = books.filter(fits);
    notes.value = { ...notes.value, ...Object.fromEntries(shown.map(book => [book.id, standardNotes({ lot: book.warnings, some: [], from: 'Hardcover' })])) };
    moodResults.value = shown.map(book => ({ ...book, fromHardcover: true }));
    viaHardcover.value = true;
    hcFound.value = shown.length;
    moodPage.value = 1;
    moodEnd.value = true;
    if (!shown.length) moodProblem.value = books.length ? `Found ${books.length} books like it, but none with those moods or that length.` : 'Hardcover has no books listed as like this one yet.';
  } catch (error) { moodProblem.value = error.message; moodResults.value = []; }
  finally { busy.value = false; }
}
const checked = computed(() => sgBooks.value.filter(book => book.id in notes.value).length);
function findCopies(book) {
  mode.value = 'search';
  query.value = `${book.title} ${book.authors?.[0] || ''}`.trim();
  search();
}
async function want(book) {
  wanted.value = { ...wanted.value, [book.id]: 'adding' };
  // Found on StoryGraph itself: its own id; otherwise StoryGraph is searched by title.
  try { await (book.storygraphId ? wantOnStoryGraph(book.storygraphId) : book.fromHardcover ? wantBookOnStoryGraph(book) : wantOnStoryGraph(book.id)); wanted.value = { ...wanted.value, [book.id]: 'done' }; }
  catch (error) { wanted.value = { ...wanted.value, [book.id]: '' }; moodProblem.value = error.message; }
}
// A result with no cover borrows StoryGraph's when it is plainly the same book.
const simpleTitle = value => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function coverFor(result) {
  if (result.coverUrl || !peek.value?.coverUrl) return result.coverUrl;
  return simpleTitle(result.title).startsWith(simpleTitle(peek.value.title)) ? peek.value.coverUrl : result.coverUrl;
}
async function loadPeek(q) {
  peek.value = null;
  openNotes.value = { ...openNotes.value, peek: false };
  if (!sgReady.value || kind.value === 'comics') return;
  try { const { book } = await peekStoryGraph(q); if (query.value.trim() === q) peek.value = book; } catch { /* no card */ }
}

const configured = computed(() => Boolean(status.value.keyConfigured));
const shelfMd5s = computed(() => new Set(props.shelfItems.map(item => item.md5).filter(Boolean)));
const STATUS = {
  queued: { label: 'Waiting', note: 'Waiting its turn' },
  downloading: { label: 'Downloading', note: 'Downloading, then checking the file' },
  done: { label: 'On your shelf', note: 'Checked and on your shelf' },
  failed: { label: 'Try again', note: 'Did not arrive' },
};
// Newest job per book, so a retry replaces its failed attempt.
const arriving = computed(() => Object.values(latestByMd5.value).slice(0, 8).map(job => ({
  ...job, coverUrl: results.value.find(result => result.md5 === job.md5)?.coverUrl || props.shelfItems.find(item => item.md5 === job.md5)?.coverUrl,
})));
function statusOf(md5) { return shelfMd5s.value.has(md5) ? 'done' : jobFor(md5)?.status || ''; }
const latestByMd5 = computed(() => {
  const map = {};
  for (const job of downloads.value) if (!map[job.md5]) map[job.md5] = job;
  return map;
});
function jobFor(md5) { return tracked.value[md5] || latestByMd5.value[md5] || null; }
function isBusy(md5) {
  const job = jobFor(md5);
  return Boolean(job && (job.status === 'queued' || job.status === 'downloading'));
}

async function call(path, options = {}) {
  const response = await fetch(`/api/v1/store${path}`, {
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
  return payload;
}

async function loadStatus() {
  try { status.value = await call('/status'); } catch { /* offline */ }
}

async function loadPublications() {
  try { const payload = await call('/publications'); publications.value = payload.publications || []; printEditions.value = payload.print || []; }
  catch { /* none */ }
}

async function buildEdition(publication) {
  if (building.value) return;
  building.value = publication.id;
  message.value = `Building “${publication.name}” edition…`;
  try {
    const payload = await call(`/publications/${publication.id}/build`, { method: 'POST', body: JSON.stringify({ limit: 10 }) });
    message.value = `Added “${payload.edition.title}” (${payload.edition.count} articles) to Library › Periodicals.`;
  } catch (error) {
    message.value = error.message;
  } finally {
    building.value = '';
  }
}

async function buildPrint(edition) {
  if (building.value) return;
  building.value = edition.id;
  message.value = `Downloading “${edition.name}” print edition… (may take a minute)`;
  try {
    const payload = await call(`/publications/print/${edition.id}/build`, { method: 'POST', body: JSON.stringify({ date: printDate.value }) });
    message.value = `Added “${payload.edition.title}” (${payload.edition.count} pages) to Library › Periodicals.`;
  } catch (error) {
    message.value = error.message;
  } finally {
    building.value = '';
  }
}

async function loadTelegram() {
  try { telegram.value = await call('/telegram/status'); channelInput.value = (telegram.value.channels || []).join(', '); }
  catch { /* none */ }
}

async function saveChannels() {
  try { telegram.value = await call('/telegram/channels', { method: 'PUT', body: JSON.stringify({ channels: channelInput.value.split(',') }) }); }
  catch (error) { message.value = error.message; }
}

async function scanTelegram() {
  scanning.value = true;
  message.value = 'Scanning Telegram channels…';
  try {
    const payload = await call('/telegram/scan', { method: 'POST', body: JSON.stringify({ sinceDays: 2 }) });
    telegramHits.value = payload.found || [];
    message.value = payload.found?.length ? `${payload.found.length} file(s) found.` : 'No PDFs found in the last 2 days.';
  } catch (error) { message.value = error.message; }
  finally { scanning.value = false; }
}

async function importTelegram(hit) {
  message.value = `Importing “${hit.name}”…`;
  try {
    await call('/telegram/import', { method: 'POST', body: JSON.stringify({ channel: hit.channel, messageId: hit.messageId, name: hit.name }) });
    message.value = `Imported “${hit.name}” to Periodicals.`;
    telegramHits.value = telegramHits.value.filter(item => item.messageId !== hit.messageId || item.channel !== hit.channel);
  } catch (error) { message.value = error.message; }
}

function pickKind(id) { if (searching.value) return; kind.value = id; search(); }
async function search(fresh = false) {
  const q = query.value.trim();
  if (!q || searching.value) return;
  searching.value = true;
  message.value = '';
  loadPeek(q);
  try {
    const payload = await call(`/search?q=${encodeURIComponent(q)}&kind=${kind.value}${fresh ? '&fresh=1' : ''}`);
    results.value = payload.results || [];
    source.value = payload.source || '';
    found.value = kind.value;
    kept.value = payload.savedAt ? { since: ago(payload.savedAt), stale: Boolean(payload.stale) } : null;
    sessionStorage.setItem(LAST_SEARCH, q);
    sessionStorage.setItem(`${LAST_SEARCH}-kind`, kind.value);
  } catch (error) { message.value = error.message; results.value = []; kept.value = null; }
  finally { searching.value = false; }
}

async function download(result) {
  if (isBusy(result.md5)) return;
  tracked.value = { ...tracked.value, [result.md5]: { md5: result.md5, title: result.title, status: 'queued' } };
  message.value = '';
  try {
    const payload = await call('/downloads', {
      method: 'POST',
      body: JSON.stringify({ md5: result.md5, title: result.title, source: result.source }),
    });
    tracked.value = { ...tracked.value, [result.md5]: payload.download };
    startPolling();
  } catch (error) {
    tracked.value = { ...tracked.value, [result.md5]: { md5: result.md5, title: result.title, status: 'failed', error: error.message } };
    message.value = error.message;
  }
}

let doneCount = null;
async function pollDownloads() {
  let payload;
  try { payload = await call('/downloads'); } catch { return; }
  downloads.value = payload.downloads || [];
  const done = downloads.value.filter(job => job.status === 'done').length;
  if (doneCount !== null && done > doneCount) emit('arrived');
  doneCount = done;
  // The server's copy of a job takes over from the local placeholder.
  for (const job of downloads.value) if (tracked.value[job.md5]?.id === job.id) delete tracked.value[job.md5];
  const active = downloads.value.some(job => job.status === 'queued' || job.status === 'downloading');
  if (!active) {
    stopPolling();
    await loadStatus();
  }
}

function startPolling() { if (!poller) poller = setInterval(pollDownloads, 1200); pollDownloads(); }
function stopPolling() { clearInterval(poller); poller = null; }

onMounted(() => {
  if (props.like) {
    mode.value = 'mood';
    likeItem.value = props.like;
    hcReady.value = true; // asked for by the book page; the server says if there is no key
    findByMood();
  }
  loadStoryGraph().then(() => { if (query.value) loadPeek(query.value.trim()); }); if (query.value) search(); loadStatus(); loadPublications(); loadTelegram(); startPolling(); });
onBeforeUnmount(stopPolling);
</script>

<template>
  <div class="split">
    <main class="page">
      <h1>Store</h1>
      <div v-if="sgReady" class="modes" role="tablist" aria-label="How to find books">
        <button type="button" role="tab" class="mode" :aria-selected="mode === 'search'" @click="mode = 'search'">Search</button>
        <button type="button" role="tab" class="mode" :aria-selected="mode === 'mood'" @click="mode = 'mood'">By mood</button>
      </div>

      <section v-if="mode === 'mood'" class="by-mood" aria-label="Find books by mood, from StoryGraph">
        <form class="describe" role="search" @submit.prevent="ask">
          <label class="label" for="describe-it">Describe it</label>
          <input id="describe-it" v-model="describe" type="search" class="k-input" placeholder="end of the world, sexual themes, dark, no gore, short… or like The Road but hopeful">
          <KButton type="submit" variant="primary" :working="moodBusy" :disabled="!describe.trim()">{{ moodBusy ? 'Looking' : 'Find' }}</KButton>
        </form>
        <div v-if="asked" class="understood" aria-live="polite">
          <span class="k-muted small">Read as</span>
          <span v-for="entry in asked.understood" :key="entry.text + entry.as" class="chip" :class="UNDERSTOOD_CLASS[entry.kind]" :title="`“${entry.text}”`">{{ entry.as }}</span>
          <span v-if="!asked.understood.length" class="k-muted small">nothing Kindred has a tag for</span>
          <span v-if="asked.rest.length" class="k-muted small">· {{ asked.understood.length ? 'not used' : 'searched as words' }}: {{ asked.rest.join(', ') }}</span>
          <span v-if="hcReady && asked.paces.length" class="k-muted small">· pace only ranks, Hardcover has none</span>
          <span v-if="loosened" class="k-muted small">· nothing had all of it, so these have most of it</span>
          <span v-if="talpa?.on && talpa.note" class="k-alarm small">· LibraryThing: {{ talpa.note }}</span>
          <span v-else-if="talpa?.on && talpa.remaining != null" class="k-muted small">· Talpa: {{ talpa.remaining }} searches left today</span>
          <span v-else-if="talpa && !talpa.on" class="k-muted small">· <button type="button" class="clear" @click="emit('settings')">Add a LibraryThing token</button> for a search that understands what you mean</span>
        </div>
        <details class="refine" :open="refineOpen" @toggle="refineOpen = $event.target.open">
        <summary>{{ asked ? 'Refine by hand' : 'Or pick it by hand' }}</summary>
        <p class="k-muted">{{ hcReady ? 'Start from a book you liked, or say what it should be about and how it should feel. Results are ranked by what is on your shelf.' : 'Pick how you want the book to feel. StoryGraph finds books its readers describe that way; then find a copy here.' }}</p>
        <template v-if="hcReady">
          <div class="choice">
            <label class="label" for="like-book">Like</label>
            <select id="like-book" v-model="likeItem" class="k-input like-book"><option value="">Any book</option><option v-for="item in likeChoices" :key="item.id" :value="item.id">{{ item.title }}</option></select>
            <span v-if="likeItem" class="k-muted small">Readers of it also liked these. Moods, length and topics below narrow them; the rest is ignored.</span>
          </div>
          <template v-if="!likeItem">
            <div class="choice">
              <label class="label" for="about-words">About</label>
              <input id="about-words" v-model="about" type="search" class="k-input about" placeholder="pandemic, survival, small town…" @keydown.enter.prevent="findByMood()">
            </div>
            <div class="choice subjects" role="group" aria-label="Subjects">
              <span class="label">Subjects</span>
              <button v-for="subject in subjects" :key="`s${subject}`" type="button" class="chip" aria-pressed="true" :aria-label="`Remove ${subject}`" @click="dropSubject(subject)">{{ subject }} <span aria-hidden="true">×</span></button>
              <button v-for="subject in shelfSubjects.filter(entry => !subjects.includes(entry.name))" :key="subject.name" type="button" class="chip" aria-pressed="false" title="On your shelf" @click="flipSubject(subject.name)">{{ subject.name }}</button>
              <form class="add-subject" @submit.prevent="addSubject()">
                <input v-model="subjectInput" list="subject-list" class="k-input find-topic" placeholder="Zombies, Horror…" aria-label="Add a subject">
                <datalist id="subject-list"><option v-for="subject in subjectList" :key="subject.name" :value="subject.name" /></datalist>
              </form>
              <template v-if="subjects.length > 1">
                <button type="button" class="chip" :aria-pressed="!subjectsAny" @click="subjectsAny = false">all of them</button>
                <button type="button" class="chip" :aria-pressed="subjectsAny" @click="subjectsAny = true">any of them</button>
              </template>
            </div>
          </template>
        </template>
        <div class="choice"><span class="label">Mood</span><button v-for="mood in sgChoices.moods" :key="mood" type="button" class="chip" :aria-pressed="wantMoods.includes(mood)" @click="flip('wantMoods', mood)">{{ mood }}</button></div>
        <div class="choice"><span class="label">Pace</span><button v-for="pace in sgChoices.paces" :key="pace" type="button" class="chip" :aria-pressed="wantPaces.includes(pace)" @click="flip('wantPaces', pace)">{{ pace }}</button></div>
        <div class="choice">
          <label class="label" for="mood-genre">Genre</label>
          <select id="mood-genre" v-model="wantGenre" class="k-input genre"><option value="">Any</option><option v-for="genre in sgChoices.genres" :key="genre" :value="genre">{{ genre }}</option></select>
          <label class="label" for="mood-length">Length</label>
          <select id="mood-length" v-model="wantLength" class="k-input genre"><option value="">Any</option><option value="short">Under 300 pages</option><option value="mid">300 to 499 pages</option><option value="long">500 pages or more</option></select>
          <label class="label" for="mood-type">Kind</label>
          <select id="mood-type" v-model="wantType" class="k-input genre"><option value="">Both</option><option value="fiction">Fiction</option><option value="nonfiction">Nonfiction</option></select>
        </div>
        <div v-if="topicChoices.total" class="choice topics" role="group" aria-label="What is in it. Each topic goes on, then off as without, then clears.">
          <span class="label">What’s in it</span>
          <input v-model="topicFind" type="search" class="k-input find-topic" placeholder="Find a topic" aria-label="Find a topic">
          <button v-for="topic in topicChoices.picked" :key="`p${topic}`" type="button" class="chip" :class="topicPicks[topic]" aria-pressed="true" @click="cycleTopic(topic)">{{ topicLabel(topic) }}</button>
          <span v-if="topicChoices.picked.length && topicChoices.list.length" class="sep" aria-hidden="true">·</span>
          <button v-for="topic in topicChoices.list" :key="topic" type="button" class="chip" :class="{ elsewhere: !topicCounts[topic] }" aria-pressed="false" :title="topicCounts[topic] ? `${topicCounts[topic]} of these books` : 'From your shelf'" @click="cycleTopic(topic)">{{ topicLabel(topic) }}</button>
          <span v-if="topicFind && !topicChoices.list.length" class="k-muted small">No topic like that yet</span>
          <button v-if="!topicFind && topicChoices.total > TOPICS_SHOWN" type="button" class="clear" @click="allTopics = !allTopics">{{ allTopics ? 'Fewer' : `All ${topicChoices.total}` }}</button>
          <button v-if="topicChoices.picked.length" type="button" class="clear" @click="topicPicks = {}">Clear</button>
        </div>
        <div v-if="Object.values(topicPicks).filter(how => how === 'with').length > 1" class="choice">
          <span class="label">Books with</span>
          <button type="button" class="chip" :aria-pressed="!topicAny" @click="topicAny = false">all of them</button>
          <button type="button" class="chip" :aria-pressed="topicAny" @click="topicAny = true">any of them</button>
        </div>
        <div class="choice">
          <label class="tick"><input v-model="skipSeries" type="checkbox"> Leave out books in a series</label>
          <label class="tick"><input v-model="skipToRead" type="checkbox"> Leave out my To-Read pile</label>
          <template v-if="hcReady && !(wantPaces.length && !likeItem)">
            <label class="label" for="sort-by">Order</label>
            <select id="sort-by" v-model="sortBy" class="k-input genre"><option v-for="[value, label] in SORTS" :key="value" :value="value">{{ label }}</option></select>
          </template>
          <KButton variant="primary" :working="moodBusy" :disabled="!anyFilter" @click="asked = null; findByMood()">{{ moodBusy ? (scan ? 'Looking through StoryGraph' : 'Looking. StoryGraph is slow, about ten seconds') : 'Find books' }}</KButton>
        </div>
        </details>
        <p v-if="moodProblem" class="k-alarm" role="alert">{{ moodProblem }}</p>
        <p v-if="hcReady && !asked" class="k-muted small">{{ wantPaces.length ? 'Pace is StoryGraph’s alone, so this search runs there; Hardcover checks what’s in each page of books.' : 'Searching Hardcover: moods, genre, length and what’s in it, all at once.' }}</p>
        <p v-if="viaHardcover && moodResults.length && !moodBusy" class="k-muted small">
          <template v-if="likeItem && likeTitle">{{ hcFound }} books readers of {{ likeTitle }} also liked, {{ SORTS.find(([value]) => value === sortBy)[1].toLowerCase() }}.</template>
          <template v-else-if="asked">{{ hcFound }} books fit that<template v-if="askSources">: {{ askSources }}</template>. {{ SORTS.find(([value]) => value === sortBy)[1] }} first; books readers tagged that way before ones only their description backs.</template>
          <template v-else>{{ hcFound.toLocaleString() }} books on Hardcover fit; showing {{ SORTS.find(([value]) => value === sortBy)[1].toLowerCase() }}.</template>
          <template v-if="softMoods"> Few had all those moods, so the moods rank them instead of ruling books out.</template>
        </p>
        <p v-if="scan" class="k-muted" role="status">Checking what’s in each book: {{ checked }} of {{ sgBooks.length }} checked, {{ matching }} fit. <button type="button" class="clear" @click="scan.stop = true">{{ scan.stop ? 'Stopping after this page' : 'Stop here' }}</button></p>
        <p v-if="Object.keys(topicPicks).length && sgBooks.length && !scan" class="k-muted small">
          {{ matching }} of {{ sgBooks.length }} books fit your topics<template v-if="checked < sgBooks.length">, {{ sgBooks.length - checked }} still being checked</template>.
          <button v-if="hiddenByTopics" type="button" class="clear" @click="showHidden = !showHidden">{{ showHidden ? 'Hide the rest' : `Show the other ${hiddenByTopics}` }}</button>
        </p>
        <h2 v-if="!moodResults.length && (popular.length || popularBusy)" class="pile-title">Popular on StoryGraph this week</h2>
        <p v-if="!moodResults.length && popularBusy" class="k-muted" role="status">Loading what is popular. About ten seconds.</p>
        <p v-else-if="!moodResults.length && popular.length" class="k-muted">The ones in your moods come first.</p>
        <ul v-if="listed.length" class="results">
          <li v-for="book in listed" :key="book.id" :class="{ unfit: showHidden && !fitsTopics(book) }">
            <span class="thumb"><KBookCover :src="book.coverUrl" thumb /></span>
            <div class="what">
              <h2><a class="k-book-title" :href="book.url" target="_blank" rel="noopener">{{ book.title }}</a></h2>
              <p>{{ authorsLine(book) }}</p>
              <p class="sg-chips"><span v-for="mood in book.moods.slice(0, 4)" :key="mood">{{ mood }}</span><span v-if="book.pace" class="pace">{{ book.pace }}-paced</span><span v-for="tag in aboutTags(book)" :key="tag" class="tag">{{ tag }}</span></p>
              <p class="k-data k-muted"><span v-for="name in sourcesOf(book)" :key="name" class="source" :title="`Found on ${name}`">{{ name }}</span>{{ [book.year, book.pages && `${book.pages} pages`].filter(Boolean).join(' · ') }}</p>
              <p v-if="showHidden && !fitsTopics(book)" class="k-alarm small">{{ whyHidden(book) }}</p>
              <p v-if="book.why" class="k-muted small why">{{ book.why }}</p>
              <p v-if="book.meaning && book.meaning >= 0.8" class="k-muted small">Close to what you described.</p>
              <p v-else-if="book.byDescription" class="k-muted small">Readers have not tagged it that way; its description says so.</p>
              <p v-if="book.missing?.length" class="k-muted small">Has most of it; no {{ book.missing.join(', ').toLowerCase() }}</p>
              <p v-if="notes[book.id]?.lot.length || notes[book.id]?.some.length" class="notes">
                <span class="k-muted">In it, from {{ notes[book.id].from || 'StoryGraph' }}</span>
                <span v-for="topic in openNotes[book.id] ? notes[book.id].lot : notes[book.id].lot.slice(0, 8)" :key="`l${topic}`" class="lot">{{ topic }}</span>
                <span v-for="topic in openNotes[book.id] ? notes[book.id].some : notes[book.id].some.slice(0, 5)" :key="`s${topic}`">{{ topic }}</span>
                <button v-if="!openNotes[book.id] && notes[book.id].lot.length + notes[book.id].some.length > 13" type="button" class="more-notes" @click="openNotes = { ...openNotes, [book.id]: true }">+{{ notes[book.id].lot.length + notes[book.id].some.length - Math.min(8, notes[book.id].lot.length) - Math.min(5, notes[book.id].some.length) }} more</button>
              </p>
              <p v-else-if="!(book.id in notes)" class="k-muted small">Checking what’s in it</p>
            </div>
            <div class="add stack">
              <p v-if="book.owned" class="k-muted">On your shelf</p>
              <KButton v-else @click="findCopies(book)">Find copies</KButton>
              <KButton variant="ghost" :working="wanted[book.id] === 'adding'" :disabled="Boolean(wanted[book.id])" @click="want(book)">{{ wanted[book.id] === 'done' ? 'On your To-Read' : 'Want to read' }}</KButton>
            </div>
          </li>
        </ul>
        <KButton v-if="moodResults.length && !moodEnd" class="more" variant="ghost" :working="moreBusy" @click="findByMood(true)">{{ moreBusy ? 'Looking' : (Object.keys(topicPicks).length ? 'Look further' : 'More books') }}</KButton>
        <template v-if="toRead.length && !moodResults.length">
          <h2 class="pile-title">Your To-Read pile on StoryGraph</h2>
          <ul class="results">
            <li v-for="book in toRead" :key="book.id">
              <span class="thumb"><KBookCover :src="book.coverUrl" thumb /></span>
              <div class="what"><h2><a class="k-book-title" :href="`https://app.thestorygraph.com/books/${book.id}`" target="_blank" rel="noopener">{{ book.title }}</a></h2><p>{{ authorsLine(book) }}</p></div>
              <KButton class="add" @click="findCopies(book)">Find copies</KButton>
            </li>
          </ul>
        </template>
      </section>

      <template v-else>
      <form class="search" @submit.prevent="search()">
        <label class="searchbox"><Search :size="20" aria-hidden="true" /><input v-model="query" type="search" aria-label="Search the store" placeholder="Title, author or ISBN"></label>
        <KButton type="submit" variant="primary" :working="searching">{{ searching ? 'Searching' : 'Search' }}</KButton>
      </form>
      <div class="filters" role="group" aria-label="What to search for">
        <button v-for="[id, label] in KINDS" :key="id" type="button" class="filter" :aria-pressed="kind === id" @click="pickKind(id)">{{ label }}</button>
      </div>
      <div class="state k-muted">
        <span role="status">{{ searching ? 'Searching' : source ? `${plural(results.length, { books: 'book', comics: 'comic' }[found] || 'result')} found${kept ? `, saved ${kept.since}` : ''}${kept?.stale ? '. Anna’s Archive did not answer just now' : ''}` : status.reachable ? 'Connected to Anna’s Archive' : 'Anna’s Archive is not reachable right now' }}</span>
        <KButton v-if="kept && !searching" variant="ghost" @click="search(true)">Search again</KButton>
        <KButton v-if="!configured" variant="ghost" @click="emit('settings')">Add a member key for faster downloads</KButton>
      </div>
      <p v-if="message" class="k-alarm" role="alert">{{ message }}</p>

      <aside v-if="peek" class="peek" aria-label="This book on StoryGraph">
        <span class="thumb"><KBookCover :src="peek.coverUrl" thumb /></span>
        <div>
          <p class="k-muted small">On StoryGraph</p>
          <p class="k-book-title">{{ peek.title }}<span v-if="peek.series" class="k-muted"> · {{ peek.series }}{{ peek.seriesIndex ? ` #${peek.seriesIndex}` : '' }}</span></p>
          <p class="small">{{ authorsLine(peek) }}<span v-if="peek.rating"> · {{ peek.rating.toFixed(2) }} stars<span v-if="peek.reviews" class="k-muted"> from {{ peek.reviews.toLocaleString() }}</span></span><span v-if="peek.pages"> · {{ peek.pages }} pages</span></p>
          <p class="sg-chips"><span v-for="entry in peek.moods" :key="entry.mood">{{ entry.mood }} {{ entry.percent }}%</span><span v-if="peek.pace" class="pace">{{ peek.pace }}-paced</span><span v-for="tag in peek.tags.slice(0, 3)" :key="tag" class="tag">{{ tag }}</span></p>
          <p v-if="peek.lot?.length || peek.some?.length" class="notes">
            <span class="k-muted">What’s in it</span>
            <span v-for="topic in openNotes.peek ? peek.lot : peek.lot.slice(0, 10)" :key="`l${topic}`" class="lot">{{ topic }}</span>
            <span v-for="topic in openNotes.peek ? peek.some : peek.some.slice(0, 6)" :key="`s${topic}`">{{ topic }}</span>
            <button v-if="!openNotes.peek && peek.lot.length + peek.some.length > 16" type="button" class="more-notes" @click="openNotes = { ...openNotes, peek: true }">+{{ peek.lot.length + peek.some.length - Math.min(10, peek.lot.length) - Math.min(6, peek.some.length) }} more</button>
          </p>
          <a :href="peek.url" target="_blank" rel="noopener" class="small">Open on StoryGraph</a>
        </div>
      </aside>
      <ul v-if="results.length" class="results">
        <li v-for="result in results" :key="result.md5">
          <span class="thumb"><KBookCover :src="coverFor(result)" thumb /></span>
          <div class="what">
            <h2><a class="k-book-title" :href="result.sourceUrl" target="_blank" rel="noopener">{{ result.title }}</a></h2>
            <p>{{ authorsLine(result) }}</p>
            <p class="k-data k-muted">{{ [result.year, result.format?.toUpperCase(), formatBytes(result.size)].filter(Boolean).join(' · ') }}</p>
          </div>
          <p v-if="statusOf(result.md5) === 'done'" class="add k-muted">On your shelf</p>
          <KButton v-else class="add" :working="isBusy(result.md5)" :aria-label="`${STATUS[statusOf(result.md5)]?.label || 'Add to shelf'}: ${result.title}`" @click="download(result)">{{ STATUS[statusOf(result.md5)]?.label || 'Add to shelf' }}</KButton>
        </li>
      </ul>
      <KEmptyState v-else-if="source && !searching" :title="found === 'all' ? 'Nothing found' : `No ${found} found`" :description="found === 'comics' ? 'Try fewer words, or just the series name.' : 'Try fewer words, or the ISBN.'" />
      </template>
    </main>

    <aside class="dock" aria-labelledby="arriving-title">
      <h2 id="arriving-title">Arriving on your shelf</h2>
      <div class="line" aria-hidden="true">
        <span v-for="job in arriving.slice(0, 4)" :key="job.id" :class="['slot', job.status]"><KBookCover v-if="job.status === 'done'" :src="job.coverUrl" thumb /></span>
      </div>
      <ul v-if="arriving.length" aria-live="polite">
        <li v-for="job in arriving" :key="job.id"><p class="k-book-title">{{ job.title || job.md5 }}</p><p :class="job.status === 'failed' ? 'k-alarm' : 'k-muted'">{{ job.status === 'failed' && job.error ? job.error : STATUS[job.status]?.note }}</p></li>
      </ul>
      <p v-else class="k-muted">Books and comics you add from the Store land here, then on your shelf.</p>
    </aside>
  </div>
</template>

<style scoped>
.results li.unfit { opacity: 0.55; }
.modes { display: inline-flex; gap: 4px; margin-top: 14px; padding: 3px; border: 1px solid var(--k-line); border-radius: 999px; }
.mode { border: 0; background: none; border-radius: 999px; padding: 6px 14px; font-size: 14px; font-weight: 600; }
.mode[aria-selected="true"] { background: var(--k-ink); color: var(--k-screen); }
.by-mood { display: grid; gap: 14px; margin-top: 16px; }
.choice { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.choice .label { width: 56px; font-size: 13px; font-weight: 600; }
.chip { padding: 5px 12px; border: 1px solid var(--k-line); border-radius: 99px; background: none; font-size: 13px; text-transform: capitalize; }
.chip[aria-pressed="true"] { border-color: var(--k-ink); background: var(--k-ink); color: var(--k-screen); }
.genre { width: auto; min-width: 180px; text-transform: capitalize; }
.tick { display: inline-flex; align-items: center; gap: 6px; font-size: 14px; }
.tick input { accent-color: var(--k-ink); }
.choice .k-button { margin-left: auto; }
.notes { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-top: 6px; font-size: 12px; }
.notes span { padding: 1px 7px; border: 1px solid var(--k-line); border-radius: 6px; color: var(--k-mid); }
.notes .lot { border-color: var(--k-mid); color: var(--k-ink); }
.notes .k-muted { padding: 0 4px 0 0; border: 0; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; font-size: 11px; }
.topics .chip.elsewhere:not([aria-pressed="true"]) { border-style: dashed; color: var(--k-mid); }
.more-notes { padding: 1px 6px; border: 0; background: none; color: var(--k-mid); font-size: 12px; text-decoration: underline; text-underline-offset: 3px; }
.topics .chip.without { border-color: var(--k-ink); background: none; color: var(--k-ink); text-decoration: line-through; }
.like-book { max-width: 340px; }
.about { width: 320px; }
.subjects .add-subject { display: inline-flex; }
.why { margin-top: 2px; }
.describe { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px; }
.describe input { flex: 1 1 360px; }
.understood { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 10px; }
.understood .chip { cursor: default; text-transform: none; }
.understood .chip.without { text-decoration: line-through; }
.understood .chip.like { border-style: dashed; }
.refine { margin: 6px 0 10px; }
.refine > summary { cursor: pointer; font-weight: 600; margin-bottom: 8px; }
.link { padding: 0; border: 0; background: none; color: inherit; font: inherit; font-weight: 600; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.source { display: inline-block; margin-right: 8px; padding: 0 6px; border: 1px solid var(--k-line); border-radius: 4px; font-size: 11px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
.topics .find-topic, .subjects .find-topic { width: 150px; padding: 4px 8px; font-size: 13px; }
.topics .sep { color: var(--k-mid); }
.clear { padding: 4px 6px; border: 0; background: none; font-size: 13px; text-decoration: underline; text-underline-offset: 3px; }
.topics .clear { padding: 4px 6px; border: 0; background: none; font-size: 13px; text-decoration: underline; text-underline-offset: 3px; }
.sg-chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.sg-chips span { padding: 1px 8px; border-radius: 99px; background: var(--k-line); font-size: 12px; text-transform: capitalize; }
.sg-chips .pace { background: none; border: 1px solid var(--k-line); }
.sg-chips .tag { background: none; color: var(--k-mid); padding-left: 2px; }
.stack { display: grid; gap: 6px; }
.more { justify-self: start; }
.pile-title { margin-top: 18px; font-size: 18px; }
.peek { display: flex; gap: 16px; margin: 4px 0 14px; padding: 14px; border: 1px solid var(--k-line); border-radius: 12px; }
.peek > div { display: grid; gap: 3px; min-width: 0; }
.small { font-size: 13px; }
.search { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 16px; }
.search .searchbox { flex: 1 1 300px; min-height: 56px; border-color: var(--k-ink); font-size: 18px; }
.search .k-button { min-height: 56px; padding: 0 26px; }
.filters { margin-top: 10px; }
.state { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 20px; min-height: 44px; margin: 8px 0; font-size: 14px; }
.results { border-top: 2px solid var(--k-ink); }
.results li { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 20px; padding: 14px 0; border-bottom: 1px solid var(--k-line); }
.thumb { flex: none; width: 60px; }
.what { flex: 1 1 240px; min-width: 0; }
.what h2 { font-size: 19px; line-height: 1.3; font-weight: 500; }
.what a { color: inherit; text-decoration: none; }
.what a:hover { text-decoration: underline; text-underline-offset: 4px; }
.what .k-data { margin-top: 5px; font-size: 13px; }
.add { flex: 0 0 152px; text-align: center; }
.line { display: flex; align-items: flex-end; gap: 6px; min-height: 118px; border-bottom: 2px solid var(--k-ink); }
.slot { width: 60px; height: 90px; overflow: hidden; border: 1.5px solid var(--k-ink); border-radius: var(--k-radius-book); background: var(--k-mark); }
.slot.done { border: 0; background: none; }
.slot.failed { border: 1.5px dashed var(--k-alarm); background: none; }
.dock li { padding: 12px 0; border-bottom: 1px solid var(--k-line); overflow-wrap: anywhere; }
.dock li p + p { margin-top: 3px; font-size: 14px; }
</style>
