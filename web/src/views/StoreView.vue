<script setup>
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { BookOpen, Download, Send, Trash2, KeyRound, Search, X } from 'lucide-vue-next';

const emit = defineEmits(['edit']);

const status = ref({ configured: false, keyConfigured: false, reachable: false });
const keyInput = ref('');
const savingKey = ref(false);
const query = ref('');
const searching = ref(false);
const source = ref('');
const results = ref([]);
const message = ref('');
const downloads = ref([]);
const shelf = ref([]);
let poller = null;

const configured = computed(() => Boolean(status.value.keyConfigured));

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

async function loadShelf() {
  try {
    const payload = await call('/../libraries/lib_local').catch(() => null);
    shelf.value = payload?.items || [];
  } catch { /* none */ }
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

async function search() {
  const q = query.value.trim();
  if (!q) return;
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
  message.value = `Queued “${result.title}”…`;
  try {
    const payload = await call('/downloads', {
      method: 'POST',
      body: JSON.stringify({ md5: result.md5, title: result.title, source: result.source }),
    });
    startPolling();
    return payload;
  } catch (error) { message.value = error.message; }
}

async function pollDownloads() {
  let payload;
  try { payload = await call('/downloads'); } catch { return; }
  downloads.value = payload.downloads || [];
  const active = downloads.value.some(job => job.status === 'queued' || job.status === 'downloading');
  if (!active) { stopPolling(); await loadShelf(); await loadStatus(); }
  const failed = downloads.value.find(job => job.status === 'failed' && !job.seen);
  if (failed) { failed.seen = true; message.value = failed.error || 'Download failed'; }
}

function startPolling() { if (!poller) poller = setInterval(pollDownloads, 1200); pollDownloads(); }
function stopPolling() { clearInterval(poller); poller = null; }

async function remove(item) {
  try { await call(`/items/${item.id}`, { method: 'DELETE' }); await loadShelf(); }
  catch (error) { message.value = error.message; }
}

async function send(item) {
  message.value = `Sending “${item.title}” to Kindle…`;
  try { await call(`/items/${item.id}/send`, { method: 'POST' }); message.value = `Sent “${item.title}” to Kindle.`; }
  catch (error) { message.value = error.message; }
}

function formatBytes(value) {
  if (!value) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = Number(value);
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
  return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

onMounted(() => { loadStatus(); loadShelf(); startPolling(); });
onBeforeUnmount(stopPolling);
</script>

<template>
  <div class="store">
    <header>
      <div><h1>Store</h1><p>Search Anna’s Archive and add EPUBs to your local shelf.</p></div>
    </header>

    <section v-if="!configured" class="key-box">
      <KeyRound :size="18" />
      <div>
        <strong>Add your Anna’s Archive secret key</strong>
        <p>Membership unlocks fast downloads and skips browser checks. Find it under Account on Anna’s Archive.</p>
        <div class="key-row">
          <input v-model="keyInput" type="password" placeholder="Secret key" @keydown.enter.prevent="saveKey" />
          <button class="primary" :disabled="savingKey" @click="saveKey">{{ savingKey ? 'Saving…' : 'Save key' }}</button>
        </div>
      </div>
    </section>

    <section v-else class="status-row">
      <span>Key configured</span>
      <span :class="{ ok: status.reachable }">{{ status.reachable ? 'Anna’s Archive reachable' : 'Anna’s Archive unreachable' }}</span>
      <button class="link" @click="clearKey">Forget key</button>
    </section>

    <p v-if="message" class="message">{{ message }}</p>

    <section class="toolbar">
      <label><Search :size="18" /><input v-model="query" placeholder="Title, author, ISBN…" @keydown.enter="search" /></label>
      <button class="primary" :disabled="searching" @click="search">{{ searching ? 'Searching…' : 'Search' }}</button>
    </section>

    <section v-if="results.length" class="grid">
      <article v-for="result in results" :key="result.md5" class="result">
        <div class="cover" :style="result.coverUrl ? { backgroundImage: `url(${result.coverUrl})` } : {}">
          <BookOpen v-if="!result.coverUrl" :size="26" />
        </div>
        <div class="info">
          <h3>{{ result.title }}</h3>
          <p>{{ result.authors?.join(', ') }}</p>
          <small>{{ [result.year, result.format?.toUpperCase(), formatBytes(result.size)].filter(Boolean).join(' · ') }}</small>
        </div>
        <button class="icon" title="Download" @click="download(result)"><Download :size="17" /></button>
      </article>
    </section>
    <section v-else-if="source" class="empty"><div><Search :size="30" /><p>No EPUBs found via {{ source }}.</p></div></section>

    <section v-if="downloads.length" class="downloads">
      <h2>Downloads</h2>
      <div v-for="job in downloads" :key="job.id" class="download">
        <span class="badge" :class="job.status">{{ job.status }}</span>
        <span>{{ job.title || job.md5 }}</span>
        <small v-if="job.error">{{ job.error }}</small>
      </div>
    </section>

    <section class="shelf">
      <h2>Local shelf <span>{{ shelf.length }}</span></h2>
      <p v-if="!shelf.length" class="muted">Nothing on the shelf yet.</p>
      <div class="grid">
        <article v-for="item in shelf" :key="item.id" class="result">
          <button class="cover" :style="item.coverUrl ? { backgroundImage: `url(${item.coverUrl})` } : {}" @click="emit('edit', item)">
            <BookOpen v-if="!item.coverUrl" :size="26" />
          </button>
          <div class="info" @click="emit('edit', item)">
            <h3>{{ item.title }}</h3>
            <p>{{ item.authors?.join(', ') }}</p>
            <small>{{ [item.format, formatBytes(item.size)].filter(Boolean).join(' · ') }}</small>
            <small v-if="item.sync?.status === 'sent'" class="sent">Sent to Kindle</small>
          </div>
          <div class="actions">
            <button class="icon" title="Send to Kindle" @click="send(item)"><Send :size="16" /></button>
            <button class="icon" title="Remove" @click="remove(item)"><Trash2 :size="16" /></button>
          </div>
        </article>
      </div>
    </section>
  </div>
</template>

<style scoped>
.store { display: grid; gap: 22px; }
.store header h1 { font-size: 38px; }
.store header p, .muted { color: #767a73; }
.key-box { display: flex; gap: 14px; padding: 18px; border: 1px solid #d7d9d2; border-radius: 14px; background: #fff; }
.key-box p { color: #767a73; font-size: 13px; margin: 4px 0 10px; }
.key-row { display: flex; gap: 8px; }
.key-row input, .toolbar input { border: 1px solid #dedfd9; border-radius: 10px; padding: 10px 12px; background: #fff; }
.key-row input { width: min(420px, 100%); }
.status-row { display: flex; align-items: center; gap: 14px; font-size: 13px; color: #767a73; }
.status-row .ok { color: #5a7a1f; }
.link { border: 0; background: none; color: #5a7a1f; text-decoration: underline; padding: 0; }
.message { color: #8a4b1f; font-size: 13px; }
.toolbar { display: flex; gap: 10px; }
.toolbar label { flex: 1; display: flex; align-items: center; gap: 10px; border: 1px solid #dedfd9; border-radius: 11px; padding: 0 13px; background: #fff; }
.toolbar label input { flex: 1; border: 0; outline: 0; padding: 12px 0; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 14px; }
.result { border: 1px solid #e0e1dc; background: #fff; border-radius: 14px; padding: 12px; display: flex; gap: 12px; align-items: flex-start; }
.result .cover { flex: 0 0 58px; height: 84px; border: 0; border-radius: 7px; background: #e9eadf center/cover no-repeat; display: grid; place-items: center; color: #74796c; }
.result .info { min-width: 0; flex: 1; cursor: pointer; }
.result h3 { font-size: 14px; line-height: 1.35; }
.result p { font-size: 12px; color: #777b74; margin-top: 4px; }
.result small { display: block; margin-top: 6px; color: #9a9d97; font-size: 11px; }
.result .sent { color: #5a7a1f; }
.actions { display: grid; gap: 6px; }
.icon { border: 1px solid #d7d9d2; background: #fff; border-radius: 8px; width: 32px; height: 32px; display: grid; place-items: center; color: #393b37; }
.downloads h2, .shelf h2 { font-size: 18px; margin-bottom: 10px; }
.downloads { display: grid; gap: 6px; }
.download { display: flex; gap: 10px; align-items: center; font-size: 13px; }
.badge { font-size: 10px; text-transform: uppercase; padding: 2px 6px; border-radius: 4px; background: #f0f1eb; }
.badge.failed { background: #fbe6df; color: #9a3d1a; }
.badge.done { background: #e7f0d2; color: #4d6a16; }
.empty { display: grid; place-items: center; padding: 40px; color: #767a73; }
</style>
