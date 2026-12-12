<script setup>
import { computed, onMounted, ref } from 'vue';
import { BookOpen, Cable, Database, FileText, HardDrive, Library, LibraryBig, Newspaper, RefreshCw, Search, ShoppingBag, Sparkles, Tablet, UploadCloud } from 'lucide-vue-next';
import ItemEditDrawer from './components/ItemEditDrawer.vue';
import StoreView from './views/StoreView.vue';
import { metadataStore } from './stores/metadata.js';
import { useLibrary } from './composables/useLibrary.js';
import * as libraryApi from './api/library.js';

const library = useLibrary();
const {
  items, shelves, activeLibraryId, activeLibrary, device, kindleLibrary, kindleItems,
  loading, scanning, loadError, syncing, goodreadsImporting, scanMessage, enrichmentJob, enriching,
  clone, replaceItem, replaceKindleItem, applyKindlePayload, loadLibraries, refreshLibraryList, open: openLibrary,
  scan: scanKindle, importGoodreads: runGoodreadsImport, syncToKindle, enrichMissing,
} = library;

// UI-local state (selection, inspector, import review).
const selected = ref(null);
// Library the selected item belongs to: the shelf or the Kindle. The drawer
// carries its own library id so saves always go to the right place.
const editingLibraryId = ref('');
const activeType = ref('book');
// 'shelf' = local books (move in), 'store' = discovery, 'kindle' = what is on the device (move out).
const view = ref('shelf');
const filter = ref('');
const saving = ref(false);
const sending = ref(false);
const removing = ref(false);
const metadataLoading = ref(false);
const inspectorOpen = ref(false);
const addingBooks = ref(false);
const addBooksInput = ref(null);
const goodreadsInput = ref(null);

const types = [
  { id: 'book', label: 'Books', icon: BookOpen },
  { id: 'periodical', label: 'Periodicals', icon: Newspaper },
  { id: 'dictionary', label: 'Dictionaries', icon: Library },
  { id: 'document', label: 'Documents', icon: FileText },
];

const viewItems = computed(() => (view.value === 'kindle' ? kindleItems.value : items.value));
const counts = computed(() => Object.fromEntries(types.map(type => [type.id, viewItems.value.filter(item => item.type === type.id).length])));
const filtered = computed(() => {
  const needle = filter.value.toLowerCase().trim();
  return viewItems.value.filter(item => item.type === activeType.value).filter(item => {
    if (!needle) return true;
    return [item.title, item.subtitle, ...(item.authors || []), ...(item.tags || []), item.series, item.format, item.asin]
      .join(' ').toLowerCase().includes(needle);
  });
});
const formatCount = computed(() => new Set(filtered.value.map(item => item.format)).size);
const activeLabel = computed(() => types.find(type => type.id === activeType.value)?.label || 'Books');
const isShelfId = id => shelves.value.some(shelf => shelf.id === id);
const kindleStatus = computed(() => {
  if (device.value.connected) return `Connected · ${kindleItems.value.length} items`;
  if (kindleLibrary.value?.lastScannedAt) return `Last scanned ${new Date(kindleLibrary.value.lastScannedAt).toLocaleString()}`;
  return 'Not scanned yet';
});

function show(next) {
  view.value = next;
  filter.value = '';
}

function choose(item, libraryId = activeLibraryId.value) {
  selected.value = clone(item);
  editingLibraryId.value = libraryId;
  inspectorOpen.value = false;
  metadataStore.clear();
}
function editLocal(item) {
  choose(item, shelves.value[0]?.id || 'lib_local');
}
// Only the drawer that is still showing `itemId` may receive a late response.
function isStillEditing(itemId, libraryId) {
  return selected.value?.id === itemId && editingLibraryId.value === libraryId;
}
// Update whichever grid holds the item: the shelf on screen or the Kindle view.
function replaceVisibleItem(item, libraryId) {
  if (!item) return;
  if (libraryId === activeLibraryId.value) replaceItem(item);
  else if (libraryId === kindleLibrary.value?.id) replaceKindleItem(item);
}
async function sendToKindle() {
  if (!selected.value || sending.value) return;
  const { id: itemId, title } = selected.value;
  const libraryId = editingLibraryId.value;
  sending.value = true;
  scanMessage.value = `Sending “${title}” to Kindle…`;
  try {
    const payload = await libraryApi.sendItemToKindle(libraryId, itemId);
    if (payload?.item) {
      replaceVisibleItem(payload.item, libraryId);
      if (isStillEditing(itemId, libraryId)) selected.value = clone(payload.item);
    }
    applyKindlePayload(payload?.kindle);
    scanMessage.value = payload?.warning || `Sent “${title}” to Kindle.`;
  } catch (error) {
    scanMessage.value = error.message;
  } finally {
    sending.value = false;
  }
}
async function removeFromKindle() {
  if (!selected.value || removing.value) return;
  const { id: itemId, title } = selected.value;
  const libraryId = editingLibraryId.value;
  if (!window.confirm(`Remove “${title}” from the Kindle?\n\nThe file is deleted from the device. Your shelf copy, if any, is kept.`)) return;
  removing.value = true;
  scanMessage.value = `Removing “${title}” from Kindle…`;
  try {
    const payload = await libraryApi.removeItemFromKindle(libraryId, itemId);
    applyKindlePayload(payload?.kindle);
    await openLibrary(activeLibraryId.value, false); // refresh the shelf's "On Kindle" marks
    if (isStillEditing(itemId, libraryId)) closeEditor();
    scanMessage.value = `Removed “${title}” from Kindle.`;
  } catch (error) {
    // 404: already gone from the device; the server dropped it from the list.
    if (error.status === 404 && error.payload?.kindle) {
      applyKindlePayload(error.payload.kindle);
      if (isStillEditing(itemId, libraryId)) closeEditor();
    }
    scanMessage.value = error.message;
  } finally {
    removing.value = false;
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
  scanMessage.value = isShelfId(libraryId) ? 'Saving to your shelf…' : 'Saving and writing metadata.calibre to Kindle…';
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
  scanMessage.value = `Adding ${files.length} book${files.length === 1 ? '' : 's'} to your shelf…`;
  try {
    const payload = await libraryApi.addLocalBooks(activeLibraryId.value, files);
    items.value = payload.library?.items || items.value;
    await refreshLibraryList();
    const failed = payload.errors?.length || 0;
    scanMessage.value = `Added ${payload.added.length} book${payload.added.length === 1 ? '' : 's'} to your shelf${failed ? `; ${failed} failed` : ''}.`;
  } catch (error) {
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
      <div class="brand"><div class="logo"><BookOpen :size="22" /></div><div><strong>Kindred</strong><span>Your books, your shelf</span></div></div>
      <div v-if="shelves.length > 1" class="library-picker"><label>Shelf</label><select v-model="activeLibraryId" @change="openLibrary(activeLibraryId)"><option v-for="lib in shelves" :key="lib.id" :value="lib.id">{{ lib.name }} · {{ lib.itemCount }}</option></select></div>
      <nav>
        <button :class="{ 'nav-active': view === 'shelf' }" @click="show('shelf')"><LibraryBig :size="18" /> Shelf <span>{{ items.length }}</span></button>
        <button :class="{ 'nav-active': view === 'store' }" @click="show('store')"><ShoppingBag :size="18" /> Store</button>
        <button :class="{ 'nav-active': view === 'kindle' }" @click="show('kindle')"><Tablet :size="18" /> Kindle <span>{{ kindleLibrary ? kindleItems.length : '' }}</span></button>
      </nav>
      <button class="device" :class="{ online: device.connected }" @click="show('kindle')"><div class="device-icon"><Cable v-if="device.connected" :size="20"/><HardDrive v-else :size="20"/></div><div><strong>{{ kindleLibrary?.name || 'Kindle' }}</strong><span>{{ kindleStatus }}</span></div></button>
    </aside>

    <main>
      <StoreView v-if="view === 'store'" @edit="editLocal" />

      <template v-else>
        <header v-if="view === 'shelf'">
          <div><h1>Shelf</h1><p>Your local books. Add EPUBs here, then send them to the Kindle from a book's details.</p></div>
          <div class="header-actions">
            <input ref="addBooksInput" type="file" accept=".epub,.zip" multiple hidden @change="addBooks" />
            <input ref="goodreadsInput" type="file" accept=".csv,text/csv" hidden @change="importGoodreads" />
            <button v-if="activeLibrary" class="primary" :disabled="addingBooks || loading" @click="addBooksInput?.click()"><UploadCloud :size="17" :class="{ spin: addingBooks }" /> {{ addingBooks ? 'Adding…' : 'Add books' }}</button>
            <button v-if="activeLibrary" class="secondary" :disabled="goodreadsImporting" @click="goodreadsInput?.click()"><UploadCloud :size="17" /> {{ goodreadsImporting ? 'Importing…' : 'Import Goodreads export' }}</button>
            <button v-if="activeLibrary" class="secondary" :disabled="enriching" @click="enrichMissing"><Sparkles :size="17" :class="{ spin: enriching }" /> {{ enriching ? `${enrichmentJob.current}/${enrichmentJob.total}` : 'Fill metadata holes' }}</button>
          </div>
        </header>
        <header v-else>
          <div><h1>Kindle</h1><p>{{ kindleLibrary ? `What was on the device at the last scan · ${kindleStatus}` : 'Connect and unlock the Kindle, close OpenMTP, then scan it.' }}</p></div>
          <div class="header-actions">
            <button class="primary" :disabled="scanning" @click="scanKindle"><RefreshCw :size="17" :class="{ spin: scanning }" /> {{ scanning ? 'Scanning…' : 'Scan Kindle' }}</button>
            <button v-if="kindleLibrary" class="secondary" :disabled="syncing || scanning" @click="syncMetadataToKindle"><UploadCloud :size="17" :class="{ spin: syncing }" /> {{ syncing ? 'Syncing…' : 'Sync Calibre catalogue' }}</button>
          </div>
        </header>

        <p v-if="scanMessage" class="status-line">{{ scanMessage }}</p>

        <section class="toolbar">
          <label><Search :size="18"/><input v-model="filter" :placeholder="`Search ${activeLabel.toLowerCase()}, authors, tags…`" /></label>
          <div class="type-tabs"><button v-for="type in types" :key="type.id" :class="{ active: activeType === type.id }" @click="activeType = type.id"><component :is="type.icon" :size="15" /> {{ type.label }} <span>{{ counts[type.id] || 0 }}</span></button></div>
        </section>

        <section v-if="loadError" class="empty load-error" role="alert"><div><Database :size="38"/><h2>Kindred could not load your libraries</h2><p>{{ loadError }}</p><button class="secondary" :disabled="loading" @click="loadLibraries">Retry</button></div></section>
        <section v-else-if="view === 'kindle' && !kindleLibrary" class="empty"><div><Cable :size="38"/><h2>No Kindle scanned yet</h2><p>Connect and unlock the Kindle, close OpenMTP, then press Scan Kindle. Kindred remembers what was on it afterwards.</p></div></section>
        <section v-else-if="view === 'shelf' && !viewItems.length" class="empty"><div><LibraryBig :size="38"/><h2>Your shelf is empty</h2><p>Add EPUB files, or find books in the Store.</p></div></section>
        <section v-else-if="!filtered.length" class="empty"><div><Database :size="38"/><h2>No {{ activeLabel.toLowerCase() }} here</h2><p>Nothing in this category{{ filter ? ' matches your search' : '' }}.</p></div></section>
        <section v-else class="grid"><button v-for="item in filtered" :key="item.id" class="book-card" @click="choose(item, view === 'kindle' ? kindleLibrary.id : activeLibraryId)"><div class="cover" :style="item.coverUrl ? { backgroundImage: `url(${item.coverUrl})` } : {}"><BookOpen v-if="!item.coverUrl" :size="28"/><span>{{ item.format }}</span></div><div class="book-info"><h3>{{ item.title }}</h3><p>{{ item.authors?.join(', ') || (item.asin ? `ASIN ${item.asin}` : 'Metadata not extracted yet') }}</p><div class="chips"><span v-if="view === 'shelf' && item.sync?.status === 'sent'" class="on-kindle">On Kindle</span><span v-for="tag in (item.tags || []).slice(0, 2)" :key="tag">{{ tag }}</span><small>{{ formatBytes(item.size) }}</small></div></div></button></section>
      </template>
    </main>

    <ItemEditDrawer
      v-if="selected"
      :item="selected"
      :types="types"
      :saving="saving"
      :metadata-loading="metadataLoading"
      :inspector-open="inspectorOpen"
      :can-send="isShelfId(editingLibraryId)"
      :sending="sending"
      :can-remove="Boolean(kindleLibrary) && editingLibraryId === kindleLibrary.id"
      :removing="removing"
      :library-id="editingLibraryId"
      @close="closeEditor"
      @save="save"
      @refresh-metadata="refreshSelectedMetadata"
      @open-inspector="openInspector"
      @close-inspector="closeInspector"
      @apply-inspector="applyInspector"
      @send="sendToKindle"
      @remove="removeFromKindle"
    />
  </div>
</template>
