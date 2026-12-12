<script setup>
import { computed, onMounted, ref } from 'vue';
import { BookOpen, Cable, Database, FileText, HardDrive, Library, Newspaper, RefreshCw, Search, ShoppingBag, Sparkles, Tags, UploadCloud } from 'lucide-vue-next';
import ItemEditDrawer from './components/ItemEditDrawer.vue';
import ImportReviewModal from './components/ImportReviewModal.vue';
import StoreView from './views/StoreView.vue';
import { metadataStore } from './stores/metadata.js';
import { useLibrary } from './composables/useLibrary.js';
import * as libraryApi from './api/library.js';

const library = useLibrary();
const {
  items, libraries, activeLibraryId, activeLibrary, device,
  loading, scanning, loadError, syncing, goodreadsImporting, scanMessage, enrichmentJob, enriching,
  clone, replaceItem, loadLibraries, refreshLibraryList, open: openLibrary,
  scan: scanKindle, importGoodreads: runGoodreadsImport, syncToKindle, enrichMissing,
} = library;

// UI-local state (selection, inspector, import review).
const selected = ref(null);
// Library the selected item belongs to. Store items live in the local library
// (lib_local), which is usually not the active one, so the drawer carries its
// own library id rather than mutating activeLibraryId.
const editingLibraryId = ref('');
const activeType = ref('book');
const view = ref('library');
const filter = ref('');
const saving = ref(false);
const sending = ref(false);
const metadataLoading = ref(false);
const inspectorOpen = ref(false);
const addingBooks = ref(false);
const importDrafts = ref([]);
const importFiles = ref([]);
const reviewingImport = ref(false);
const addBooksInput = ref(null);
const goodreadsInput = ref(null);

const types = [
  { id: 'book', label: 'Books', icon: BookOpen },
  { id: 'periodical', label: 'Periodicals', icon: Newspaper },
  { id: 'dictionary', label: 'Dictionaries', icon: Library },
  { id: 'document', label: 'Documents', icon: FileText },
];

const counts = computed(() => Object.fromEntries(types.map(type => [type.id, items.value.filter(item => item.type === type.id).length])));
const tagsCount = computed(() => new Set(items.value.flatMap(item => item.tags || [])).size);
const filtered = computed(() => {
  const needle = filter.value.toLowerCase().trim();
  return items.value.filter(item => item.type === activeType.value).filter(item => {
    if (!needle) return true;
    return [item.title, item.subtitle, ...(item.authors || []), ...(item.tags || []), item.series, item.format, item.asin]
      .join(' ').toLowerCase().includes(needle);
  });
});
const formatCount = computed(() => new Set(filtered.value.map(item => item.format)).size);
const localLibraries = computed(() => libraries.value.filter(library => library.kind === 'local'));
const activeLabel = computed(() => types.find(type => type.id === activeType.value)?.label || 'Library');

function choose(item, libraryId = activeLibraryId.value) {
  selected.value = clone(item);
  editingLibraryId.value = libraryId;
  inspectorOpen.value = false;
  metadataStore.clear();
}
function editLocal(item) {
  choose(item, 'lib_local');
}
// Only the drawer that is still showing `itemId` may receive a late response.
function isStillEditing(itemId, libraryId) {
  return selected.value?.id === itemId && editingLibraryId.value === libraryId;
}
// Update the grid only when the item belongs to the library on screen.
function replaceVisibleItem(item, libraryId) {
  if (item && libraryId === activeLibraryId.value) replaceItem(item);
}
async function sendToKindle() {
  if (!selected.value || sending.value) return;
  sending.value = true;
  scanMessage.value = `Sending “${selected.value.title}” to Kindle…`;
  try {
    const response = await fetch(`/api/v1/store/items/${encodeURIComponent(selected.value.id)}/send`, { method: 'POST' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Send failed');
    if (payload.item) replaceVisibleItem(payload.item, editingLibraryId.value);
    scanMessage.value = `Sent “${selected.value.title}” to Kindle.`;
  } catch (error) {
    scanMessage.value = error.message;
  } finally {
    sending.value = false;
  }
}
function closeEditor() {
  selected.value = null;
  editingLibraryId.value = '';
  inspectorOpen.value = false;
  metadataStore.clear();
}
function openInspector() {
  metadataStore.clear();
  inspectorOpen.value = true;
}
function closeInspector() {
  inspectorOpen.value = false;
  metadataStore.clear();
}
function applyInspector(payload) {
  // The inspector has already persisted the item; payload is { item, coverUrl }.
  const resolved = payload?.item || {};
  if (!selected.value) return;
  const next = {
    ...selected.value,
    ...resolved,
    coverUrl: payload?.coverUrl || resolved.coverUrl || selected.value.coverUrl,
    metadataSource: {
      ...(selected.value.metadataSource || {}),
      ...(resolved.metadataProvenance || {}),
    },
  };
  selected.value = next;
  replaceVisibleItem(next, editingLibraryId.value);
  inspectorOpen.value = false;
  metadataStore.clear();
}

async function save() {
  if (!selected.value || saving.value) return;
  const itemId = selected.value.id;
  const libraryId = editingLibraryId.value;
  saving.value = true;
  scanMessage.value = 'Saving locally and writing metadata.calibre to Kindle…';
  try {
    // 207 (saved locally, Kindle sync failed) is a 2xx, so it arrives here as a
    // normal payload with `warning`. A 409 from older servers ("nothing to
    // write") is folded into { item: null, sync: { written: false } }.
    const payload = await libraryApi.saveItemWithSync(libraryId, itemId, selected.value, { sync: true });
    const item = payload.item || await libraryApi.getItem(libraryId, itemId).catch(() => null);
    if (item) {
      replaceVisibleItem(item, libraryId);
      if (isStillEditing(itemId, libraryId)) selected.value = clone(item);
    }
    scanMessage.value = libraryApi.describeSaveResult(payload);
  } catch (error) {
    scanMessage.value = error.message;
  } finally {
    saving.value = false;
  }
}

async function refreshSelectedMetadata() {
  if (!selected.value) return;
  const itemId = selected.value.id;
  const libraryId = editingLibraryId.value;
  metadataLoading.value = true;
  try {
    const payload = await libraryApi.enrichItem(libraryId, itemId);
    replaceVisibleItem(payload.item, libraryId);
    if (isStillEditing(itemId, libraryId)) selected.value = clone(payload.item);
  } catch (error) {
    scanMessage.value = error.message;
  } finally {
    metadataLoading.value = false;
  }
}

async function addBooks(event) {
  const files = [...(event.target.files || [])];
  event.target.value = '';
  if (!files.length || !activeLibraryId.value) return;
  addingBooks.value = true;
  scanMessage.value = `Adding ${files.length} book${files.length === 1 ? '' : 's'} to the local library…`;
  try {
    const payload = await libraryApi.addLocalBooks(activeLibraryId.value, files);
    items.value = payload.library?.items || items.value;
    await refreshLibraryList();
    const failed = payload.errors?.length || 0;
    scanMessage.value = `Added ${payload.added.length} book${payload.added.length === 1 ? '' : 's'} to the local library${failed ? `; ${failed} failed` : ''}.`;
  } catch (error) {
    scanMessage.value = libraryApi.describeUploadError(error);
  } finally {
    addingBooks.value = false;
  }
}

function cancelBookImport() {
  reviewingImport.value = false;
  importDrafts.value = [];
  importFiles.value = [];
}

async function sendReviewedBooks() {
  if (!importFiles.value.length) return;
  addingBooks.value = true;
  scanMessage.value = `Sending ${importFiles.value.length} reviewed book${importFiles.value.length === 1 ? '' : 's'} to Kindle…`;
  try {
    const payload = await libraryApi.addBooks(activeLibraryId.value, importFiles.value, importDrafts.value);
    library.applyLibraryPayload(payload.library);
    await refreshLibraryList();
    const failed = payload.errors?.length || 0;
    scanMessage.value = `Added ${payload.added.length} reviewed book${payload.added.length === 1 ? '' : 's'} to Kindle${failed ? `; ${failed} failed` : ''}.`;
    cancelBookImport();
  } catch (error) {
    // 422 when every file failed: { error, added, errors } — show per-file reasons.
    scanMessage.value = libraryApi.describeUploadError(error);
  } finally {
    addingBooks.value = false;
  }
}

async function importGoodreads(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file || !activeLibraryId.value) return;
  const csv = await file.text();
  await runGoodreadsImport(csv);
}

function syncMetadataToKindle() {
  return syncToKindle(preview => window.confirm(
    `Write ${preview.changedEntries} changed entr${preview.changedEntries === 1 ? 'y' : 'ies'} to metadata.calibre on the connected Kindle?\n\n`
    + `${preview.skippedEntries || 0} books cannot be matched. A local backup will be created before writing.`,
  ));
}

function formatBytes(bytes = 0) {
  if (!bytes) return '';
  return bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
}

onMounted(loadLibraries);
</script>

<template>
  <div class="shell">
    <aside class="sidebar">
      <div class="brand"><div class="logo"><BookOpen :size="22" /></div><div><strong>Kindred</strong><span>API-first library manager</span></div></div>
      <div class="library-picker"><label>Library</label><select v-model="activeLibraryId" @change="openLibrary(activeLibraryId)"><option v-for="lib in localLibraries" :key="lib.id" :value="lib.id">{{ lib.name }} · {{ lib.itemCount }}</option></select></div>
      <nav><button :class="{ 'nav-active': view === 'store' }" @click="view = 'store'"><ShoppingBag :size="18" /> Store</button><button v-for="type in types" :key="type.id" :class="{ 'nav-active': view === 'library' && activeType === type.id }" @click="view = 'library'; activeType = type.id"><component :is="type.icon" :size="18" /> {{ type.label }} <span>{{ counts[type.id] || 0 }}</span></button><button><Tags :size="18" /> Tags <span>{{ tagsCount }}</span></button></nav>
      <div class="device" :class="{ online: device.connected || activeLibrary }"><div class="device-icon"><Cable v-if="device.connected" :size="20"/><HardDrive v-else :size="20"/></div><div><strong>{{ activeLibrary?.name || 'No saved library' }}</strong><span>{{ device.connected ? `Connected · ${device.objectCount || 0} objects` : (activeLibrary ? `Offline · ${activeLibrary.itemCount || items.length} saved items` : 'Scan a Kindle once') }}</span></div></div>
    </aside>

    <main>
      <StoreView v-if="view === 'store'" @edit="editLocal" />
      <header v-if="view === 'library'"><div><h1>{{ activeLabel }}</h1><p>{{ activeLibrary ? `${activeLibrary.name} · available offline` : 'Your local books.' }}</p></div><div class="header-actions"><input ref="addBooksInput" type="file" accept=".epub,.mobi,.azw,.azw3,.pdf,.kfx" multiple hidden @change="addBooks" /><input ref="goodreadsInput" type="file" accept=".csv,text/csv" hidden @change="importGoodreads" /><button v-if="activeLibrary" class="primary" :disabled="addingBooks || loading || scanning" @click="addBooksInput?.click()"><UploadCloud :size="17" :class="{ spin: addingBooks }" /> {{ addingBooks ? 'Adding…' : 'Add books' }}</button><button v-if="activeLibrary" class="secondary" :disabled="goodreadsImporting" @click="goodreadsInput?.click()"><UploadCloud :size="17" /> {{ goodreadsImporting ? 'Importing…' : 'Import Goodreads export' }}</button><button v-if="activeLibrary" class="secondary" :disabled="syncing || loading || scanning" @click="syncMetadataToKindle"><UploadCloud :size="17" :class="{ spin: syncing }" /> {{ syncing ? 'Syncing…' : 'Sync Calibre catalogue' }}</button><button v-if="activeLibrary" class="secondary" :disabled="enriching" @click="enrichMissing"><Sparkles :size="17" :class="{ spin: enriching }" /> {{ enriching ? `${enrichmentJob.current}/${enrichmentJob.total}` : 'Fill metadata holes' }}</button><button class="secondary" :disabled="scanning || loading" @click="scanKindle"><RefreshCw :size="17" :class="{ spin: scanning }" /> {{ scanning ? 'Scanning…' : 'Scan Kindle' }}</button></div></header>
      <section v-if="view === 'library'" class="toolbar"><label><Search :size="18"/><input v-model="filter" :placeholder="`Search ${activeLabel.toLowerCase()}, authors, tags…`" /></label><div class="summary"><span>{{ filtered.length }} items</span><span>{{ formatCount }} formats</span></div></section>
      <section v-if="view === 'library' && loadError" class="empty load-error" role="alert"><div><Database :size="38"/><h2>Kindred could not load your libraries</h2><p>{{ loadError }}</p><button class="secondary" :disabled="loading" @click="loadLibraries">Retry</button></div></section>
      <section v-else-if="view === 'library' && !activeLibrary" class="empty"><div><Cable :size="38"/><h2>No saved library yet</h2><p>Connect and unlock a Kindle, close OpenMTP, then scan it once. Kindred will remember it afterwards.</p><p v-if="scanMessage"><code>{{ scanMessage }}</code></p></div></section>
      <section v-else-if="view === 'library' && !filtered.length" class="empty"><div><Database :size="38"/><h2>No {{ activeLabel.toLowerCase() }} found</h2><p>The resolver found nothing in this category.</p></div></section>
      <section v-else-if="view === 'library'" class="grid"><button v-for="item in filtered" :key="item.id" class="book-card" @click="choose(item)"><div class="cover" :style="item.coverUrl ? { backgroundImage: `url(${item.coverUrl})` } : {}"><BookOpen v-if="!item.coverUrl" :size="28"/><span>{{ item.format }}</span></div><div class="book-info"><h3>{{ item.title }}</h3><p>{{ item.authors?.join(', ') || (item.asin ? `ASIN ${item.asin}` : 'Metadata not extracted yet') }}</p><div class="chips"><span v-for="tag in (item.tags || []).slice(0, 2)" :key="tag">{{ tag }}</span><small>{{ formatBytes(item.size) }}</small></div></div></button></section>
    </main>

    <ImportReviewModal
      v-if="reviewingImport"
      :drafts="importDrafts"
      :busy="addingBooks"
      :format-bytes="formatBytes"
      @cancel="cancelBookImport"
      @send="sendReviewedBooks"
    />

    <ItemEditDrawer
      v-if="selected"
      :item="selected"
      :types="types"
      :saving="saving"
      :metadata-loading="metadataLoading"
      :inspector-open="inspectorOpen"
      :can-send="activeLibrary?.kind === 'local'"
      :sending="sending"
      :library-id="editingLibraryId"
      @close="closeEditor"
      @save="save"
      @refresh-metadata="refreshSelectedMetadata"
      @open-inspector="openInspector"
      @close-inspector="closeInspector"
      @apply-inspector="applyInspector"
      @send="sendToKindle"
    />
  </div>
</template>
