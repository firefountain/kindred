<script setup>
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { Search } from 'lucide-vue-next';
import { KBookCover, KButton, KEmptyState } from '@kindred/ui';
import { authorsLine, ago, formatBytes, plural } from '../library/books.js';
import { discoverOnStoryGraph, getPopular, getStoryGraphMoods, getStoryGraphShelfStatus, peekStoryGraph, wantOnStoryGraph } from '../api/storygraph.js';

const props = defineProps({ shelfItems: { type: Array, required: true }, find: { type: String, default: '' } });
// `arrived` fires once a download has landed, so the shelf can be reloaded.
const emit = defineEmits(['arrived', 'settings']);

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
const wantPaces = ref([]);
const wantGenre = ref('');
const wantLength = ref('');
const wantType = ref('');
const skipSeries = ref(false);
const skipToRead = ref(false);
const anyFilter = computed(() => wantMoods.value.length || wantPaces.value.length || wantGenre.value || wantLength.value || wantType.value);
// Before any search: what is popular on StoryGraph this week, in your moods' order.
const popular = ref([]);
const popularBusy = ref(false);
async function loadPopular() {
  if (popular.value.length || popularBusy.value) return;
  popularBusy.value = true;
  try { popular.value = (await getPopular()).books; } catch { /* optional */ } finally { popularBusy.value = false; }
}
watch(() => mode.value, value => { if (value === 'mood') loadPopular(); });
const listed = computed(() => (moodResults.value.length ? moodResults.value : popular.value));
const moodResults = ref([]);
const moodBusy = ref(false);
const moodProblem = ref('');
const toRead = ref([]);
const wanted = ref({});
const lists = { wantMoods, wantPaces };
// Takes the ref's name: refs passed from the template arrive already unwrapped.
const flip = (name, value) => { const list = lists[name]; list.value = list.value.includes(value) ? list.value.filter(entry => entry !== value) : [...list.value, value]; };
async function loadStoryGraph() {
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
async function findByMood(more = false) {
  if (moodBusy.value || moreBusy.value || !anyFilter.value) return;
  const busy = more ? moreBusy : moodBusy;
  busy.value = true;
  moodProblem.value = '';
  const page = more ? moodPage.value + 1 : 1;
  try {
    const { books } = await discoverOnStoryGraph({ moods: wantMoods.value, paces: wantPaces.value, genres: wantGenre.value ? [wantGenre.value] : [], page, length: wantLength.value, type: wantType.value, skipSeries: skipSeries.value, skipToRead: skipToRead.value });
    const seen = new Set(more ? moodResults.value.map(book => book.id) : []);
    const fresh = books.filter(book => !seen.has(book.id));
    moodResults.value = more ? [...moodResults.value, ...fresh] : fresh;
    moodPage.value = page;
    moodEnd.value = !books.length;
    if (!moodResults.value.length) moodProblem.value = 'StoryGraph has nothing with all of those. Try fewer moods.';
  } catch (error) { moodProblem.value = error.message; if (!more) moodResults.value = []; }
  finally { busy.value = false; }
}
function findCopies(book) {
  mode.value = 'search';
  query.value = `${book.title} ${book.authors?.[0] || ''}`.trim();
  search();
}
async function want(book) {
  wanted.value = { ...wanted.value, [book.id]: 'adding' };
  try { await wantOnStoryGraph(book.id); wanted.value = { ...wanted.value, [book.id]: 'done' }; }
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

onMounted(() => { loadStoryGraph().then(() => { if (query.value) loadPeek(query.value.trim()); }); if (query.value) search(); loadStatus(); loadPublications(); loadTelegram(); startPolling(); });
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
        <p class="k-muted">Pick how you want the book to feel. StoryGraph finds books its readers describe that way; then find a copy here.</p>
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
        <div class="choice">
          <label class="tick"><input v-model="skipSeries" type="checkbox"> Leave out books in a series</label>
          <label class="tick"><input v-model="skipToRead" type="checkbox"> Leave out my To-Read pile</label>
          <KButton variant="primary" :working="moodBusy" :disabled="!anyFilter" @click="findByMood()">{{ moodBusy ? 'Looking. StoryGraph is slow, about ten seconds' : 'Find books' }}</KButton>
        </div>
        <p v-if="moodProblem" class="k-alarm" role="alert">{{ moodProblem }}</p>
        <h2 v-if="!moodResults.length && (popular.length || popularBusy)" class="pile-title">Popular on StoryGraph this week</h2>
        <p v-if="!moodResults.length && popularBusy" class="k-muted" role="status">Loading what is popular. About ten seconds.</p>
        <p v-else-if="!moodResults.length && popular.length" class="k-muted">The ones in your moods come first.</p>
        <ul v-if="listed.length" class="results">
          <li v-for="book in listed" :key="book.id">
            <span class="thumb"><KBookCover :src="book.coverUrl" thumb /></span>
            <div class="what">
              <h2><a class="k-book-title" :href="book.url" target="_blank" rel="noopener">{{ book.title }}</a></h2>
              <p>{{ authorsLine(book) }}</p>
              <p class="sg-chips"><span v-for="mood in book.moods" :key="mood">{{ mood }}</span><span v-if="book.pace" class="pace">{{ book.pace }}-paced</span><span v-for="tag in book.tags.filter(tag => !/^(non-?)?fiction$/i.test(tag)).slice(0, 3)" :key="tag" class="tag">{{ tag }}</span></p>
              <p class="k-data k-muted">{{ [book.year, book.pages && `${book.pages} pages`].filter(Boolean).join(' · ') }}</p>
              <p v-if="book.why && !moodResults.length" class="k-muted small">{{ book.why }}</p>
            </div>
            <div class="add stack">
              <p v-if="book.owned" class="k-muted">On your shelf</p>
              <KButton v-else @click="findCopies(book)">Find copies</KButton>
              <KButton variant="ghost" :working="wanted[book.id] === 'adding'" :disabled="Boolean(wanted[book.id])" @click="want(book)">{{ wanted[book.id] === 'done' ? 'On your To-Read' : 'Want to read' }}</KButton>
            </div>
          </li>
        </ul>
        <KButton v-if="moodResults.length && !moodEnd" class="more" variant="ghost" :working="moreBusy" @click="findByMood(true)">{{ moreBusy ? 'Looking' : 'More books' }}</KButton>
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
          <p v-if="peek.warnings.length" class="k-muted small">A lot of: {{ peek.warnings.join(', ') }}</p>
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
