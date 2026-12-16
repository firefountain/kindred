<script setup>
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { Search } from 'lucide-vue-next';
import { KBookCover, KButton, KEmptyState } from '@kindred/ui';
import { authorsLine, ago, formatBytes, plural } from '../library/books.js';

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
const deepbridKey = ref('');
const usenetQuery = ref('');
const usenetResults = ref([]);
const usenetJobs = ref([]);
const usenetBusy = ref(false);
const building = ref('');
let poller = null;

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

onMounted(() => { if (query.value) search(); loadStatus(); loadPublications(); loadTelegram(); startPolling(); });
onBeforeUnmount(stopPolling);
</script>

<template>
  <div class="split">
    <main class="page">
      <h1>Store</h1>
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

      <ul v-if="results.length" class="results">
        <li v-for="result in results" :key="result.md5">
          <span class="thumb"><KBookCover :src="result.coverUrl" thumb /></span>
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
