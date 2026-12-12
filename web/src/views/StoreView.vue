<script setup>
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { Search } from 'lucide-vue-next';
import { KBookCover, KButton, KEmptyState } from '@kindred/ui';
import { authorsLine, formatBytes, plural } from '../library/books.js';

const props = defineProps({ shelfItems: { type: Array, required: true } });
// `arrived` fires once a download has landed, so the shelf can be reloaded.
const emit = defineEmits(['arrived']);

const status = ref({ configured: false, keyConfigured: false, reachable: false });
const keyInput = ref('');
const savingKey = ref(false);
const query = ref('');
const searching = ref(false);
const source = ref('');
const results = ref([]);
const message = ref('');
const downloads = ref([]);
const tracked = ref({});
const publications = ref([]);
const printEditions = ref([]);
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

async function saveKey() {
  if (!keyInput.value.trim()) return;
  savingKey.value = true;
  message.value = '';
  try {
    status.value = await call('/key', { method: 'PUT', body: JSON.stringify({ key: keyInput.value.trim() }) });
    keyInput.value = '';
  } catch (error) { message.value = error.message; }
  finally { savingKey.value = false; }
}

async function clearKey() {
  try { status.value = await call('/key', { method: 'DELETE' }); }
  catch (error) { message.value = error.message; }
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
    const payload = await call(`/publications/print/${edition.id}/build`, { method: 'POST', body: JSON.stringify({}) });
    message.value = `Added “${payload.edition.title}” (${payload.edition.count} pages) to Library › Periodicals.`;
  } catch (error) {
    message.value = error.message;
  } finally {
    building.value = '';
  }
}

async function search() {
  const q = query.value.trim();
  if (!q || searching.value) return;
  searching.value = true;
  message.value = '';
  try {
    const payload = await call(`/search?q=${encodeURIComponent(q)}`);
    results.value = payload.results || [];
    source.value = payload.source || '';
  } catch (error) { message.value = error.message; results.value = []; }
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

onMounted(() => { loadStatus(); loadPublications(); startPolling(); });
onBeforeUnmount(stopPolling);
</script>

<template>
  <div class="split">
    <main class="page">
      <h1>Store</h1>
      <form class="search" @submit.prevent="search">
        <label class="searchbox"><Search :size="20" aria-hidden="true" /><input v-model="query" type="search" aria-label="Search the store" placeholder="Title, author or ISBN"></label>
        <KButton type="submit" variant="primary" :working="searching">{{ searching ? 'Searching' : 'Search' }}</KButton>
      </form>
      <div class="state k-muted">
        <span role="status">{{ source && !searching ? `${plural(results.length, 'EPUB')} found` : status.reachable ? 'Connected to Anna’s Archive' : 'Anna’s Archive is not reachable right now' }}</span>
        <span v-if="configured" class="key">Member key saved <KButton variant="ghost" @click="clearKey">Forget key</KButton></span>
      </div>
      <p v-if="message" class="k-alarm" role="alert">{{ message }}</p>

      <form v-if="!configured" class="key-form" @submit.prevent="saveKey">
        <label for="store-key"><strong>Add your Anna’s Archive key</strong><br><span class="k-muted">Optional. Members get faster downloads and skip the browser check. It is under Account on Anna’s Archive.</span></label>
        <div><input id="store-key" v-model="keyInput" type="password" autocomplete="off" class="k-input"><KButton type="submit" :working="savingKey">{{ savingKey ? 'Saving' : 'Save key' }}</KButton></div>
      </form>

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
      <KEmptyState v-else-if="source && !searching" title="No EPUBs found" description="Try fewer words, or the ISBN." />
    </main>

    <aside class="dock" aria-labelledby="arriving-title">
      <h2 id="arriving-title">Arriving on your shelf</h2>
      <div class="line" aria-hidden="true">
        <span v-for="job in arriving.slice(0, 4)" :key="job.id" :class="['slot', job.status]"><KBookCover v-if="job.status === 'done'" :src="job.coverUrl" thumb /></span>
      </div>
      <ul v-if="arriving.length" aria-live="polite">
        <li v-for="job in arriving" :key="job.id"><p class="k-book-title">{{ job.title || job.md5 }}</p><p :class="job.status === 'failed' ? 'k-alarm' : 'k-muted'">{{ job.status === 'failed' && job.error ? job.error : STATUS[job.status]?.note }}</p></li>
      </ul>
      <p v-else class="k-muted">Books you add from the Store land here, then on your shelf.</p>
    </aside>
  </div>
</template>

<style scoped>
.search { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 16px; }
.search .searchbox { flex: 1 1 300px; min-height: 56px; border-color: var(--k-ink); font-size: 18px; }
.search .k-button { min-height: 56px; padding: 0 26px; }
.state { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 20px; min-height: 44px; margin: 8px 0; font-size: 14px; }
.key { display: flex; align-items: center; }
.key-form { display: flex; flex-wrap: wrap; align-items: end; gap: 12px 32px; padding: 18px 0; border-top: 1px solid var(--k-line); }
.key-form label { flex: 1 1 300px; max-width: 60ch; }
.key-form div { flex: 1 1 300px; display: flex; gap: 8px; }
.key-form .k-button { flex: none; }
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
