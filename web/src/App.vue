<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Search, Settings } from 'lucide-vue-next';
import { KButton, KEmptyState } from '@kindred/ui';
import ConfirmDialog from './components/ConfirmDialog.vue';
import BookView from './views/BookView.vue';
import CompareView from './views/CompareView.vue';
import ForYouView from './views/ForYouView.vue';
import KindleView from './views/KindleView.vue';
import ReadingView from './views/ReadingView.vue';
import SettingsView from './views/SettingsView.vue';
import ShelfView from './views/ShelfView.vue';
import StoreView from './views/StoreView.vue';
import { metadataStore } from './stores/metadata.js';
import { useLibrary } from './composables/useLibrary.js';
import { useReading } from './composables/useReading.js';
import { changedFields, isKindleFolder, isOnKindle, isOnShelf, kindleCopy, plural } from './library/books.js';
import * as libraryApi from './api/library.js';
import { getStoryGraphForItem } from './api/storygraph.js';

const {
  items, shelves, activeLibraryId, activeLibrary, device, kindleLibrary, kindleItems,
  loading, scanning, loadError, syncing, goodreadsImporting, scanMessage, messageFailed, fail, enrichmentJob, enriching,
  clone, replaceItem, replaceKindleItem, applyKindlePayload, loadLibraries, refreshLibraryList, open: openLibrary,
  scan: scanKindle, importGoodreads: runGoodreadsImport, syncToKindle, enrichMissing,
} = useLibrary();

// 'shelf' = local books (move in), 'store' = discovery, 'foryou' = suggestions, 'reading' = progress and statistics, 'kindle' = what is on the device (move out).
const view = ref('shelf');
const filter = ref('');
// The open book: `selected` is the draft being edited, `saved` the stored copy.
// It carries its own library id so saves always go to the right place.
const selected = ref(null);
const saved = ref(null);
const editingLibraryId = ref('');
const comparing = ref(false);
// Rechecking several books in a row: { books, index, saved }.
const recheck = ref(null);
const saving = ref(false);
const finding = ref(false);
const addingBooks = ref(false);
const picked = ref([]); // shelf ids pulled out to send
const sendingId = ref('');
const failedId = ref('');
const removingId = ref('');
const dialog = ref(null);
const storeQuery = ref(''); // a search the Store runs as it opens

const changes = computed(() => (selected.value ? changedFields(saved.value, selected.value).length : 0));
// The open book as the Kindle knows it, whichever list it was opened from.
const openKindleCopy = computed(() => selected.value && (isShelfId(editingLibraryId.value) ? kindleCopy(saved.value, kindleItems.value) : saved.value));
const isShelfId = id => shelves.value.some(shelf => shelf.id === id);
const kindleStatus = computed(() => {
  if (scanning.value) return 'Scanning';
  if (device.value.connected) return 'Connected';
  if (!kindleLibrary.value?.lastScannedAt) return 'Not scanned yet';
  return `Last scanned ${new Date(kindleLibrary.value.lastScannedAt).toLocaleString(undefined, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}`;
});
function matchesSearch(item) {
  const needle = filter.value.toLowerCase().trim();
  return !needle || [item.title, item.subtitle, ...(item.authors || []), ...(item.tags || []), item.series, item.format, item.asin]
    .join(' ').toLowerCase().includes(needle);
}

// Opening a book and comparing its sources each add a browser history step, so
// the Back button closes them instead of leaving Kindred.
// ponytail: places are not in the URL; add a router when links to a book are needed.
async function leaveBook() {
  if (!changes.value) return true;
  return dialog.value.ask({
    title: `Leave without saving ${plural(changes.value, 'change')}?`,
    body: `Your edits to “${saved.value.title}” will be lost.`,
    yes: 'Leave without saving', no: 'Keep editing', danger: true,
  });
}
async function onHistoryBack() {
  if (recheck.value) return closeBook();
  if (comparing.value) return closeCompare();
  if (!selected.value) return;
  if (changes.value) {
    history.pushState({}, '');
    if (!await leaveBook()) return;
  }
  closeBook();
}
function goBack() { history.back(); }
function closeCompare() {
  comparing.value = false;
  metadataStore.clear();
}
function closeBook() {
  closeCompare();
  recheck.value = null;
  selected.value = null;
  saved.value = null;
  editingLibraryId.value = '';
}
async function show(next) {
  if (selected.value && !await leaveBook()) return;
  closeBook();
  // Store downloads can finish while another place is open.
  if (view.value === 'store' && activeLibraryId.value) reloadShelf();
  if (view.value !== next) filter.value = '';
  view.value = next;
  window.scrollTo(0, 0);
}
const storeLike = ref(''); // a shelf book whose look-alikes the Store finds as it opens
async function likeInStore(itemId) {
  storeLike.value = itemId;
  await show('store');
  await nextTick();
  storeLike.value = '';
}
async function findInStore(query) {
  storeQuery.value = query;
  await show('store');
  await nextTick(); // the Store has read it by now
  storeQuery.value = ''; // only for this visit
}
async function reloadShelf() {
  await openLibrary(activeLibraryId.value, false);
}

function setSelected(item) {
  selected.value = clone(item);
  saved.value = clone(item);
}
function choose(item, libraryId) {
  setSelected(item);
  editingLibraryId.value = libraryId;
  history.pushState({}, '');
  window.scrollTo(0, 0);
}
function compare() {
  metadataStore.clear();
  comparing.value = true;
  history.pushState({}, '');
  window.scrollTo(0, 0);
}
// One book after another through Compare sources; nothing is saved unpicked.
function startRecheck(list, libraryId) {
  const books = list.filter(item => item.type === 'book');
  if (!books.length) { scanMessage.value = 'There are no books to recheck.'; return; }
  scanMessage.value = '';
  recheck.value = { books, index: 0, saved: 0 };
  editingLibraryId.value = libraryId;
  setSelected(books[0]);
  compare();
}
function nextRecheck() {
  const { books, index, saved: total } = recheck.value;
  if (index + 1 === books.length) {
    scanMessage.value = `Rechecked ${plural(books.length, 'book')}. ${total ? `Saved ${plural(total, 'change')}.` : 'Nothing was changed.'}`;
    return goBack();
  }
  metadataStore.clear();
  recheck.value.index += 1;
  setSelected(books[index + 1]);
  window.scrollTo(0, 0);
}
// Only the book that is still open may receive a late response.
function isStillEditing(itemId, libraryId) {
  return selected.value?.id === itemId && editingLibraryId.value === libraryId;
}
// Update whichever list holds the item: the shelf on screen or the Kindle.
function replaceVisibleItem(item, libraryId) {
  if (!item) return;
  if (libraryId === activeLibraryId.value) replaceItem(item);
  else if (libraryId === kindleLibrary.value?.id) replaceKindleItem(item);
}

// Copies books one at a time; the Kindle takes a single transfer at once.
// Stops at the first failure and leaves the rest picked, so Send can be retried.
async function sendBooks(books, libraryId) {
  if (sendingId.value || !books.length) return;
  failedId.value = '';
  let sent = 0;
  let warning = '';
  for (const { id, title } of books) {
    sendingId.value = id;
    scanMessage.value = `Copying “${title}”${books.length > 1 ? ` (${sent + 1} of ${books.length})` : ''}. Keep the Kindle awake and plugged in.`;
    try {
      const payload = await libraryApi.sendItemToKindle(libraryId, id);
      replaceVisibleItem(payload?.item, libraryId);
      if (payload?.item && isStillEditing(id, libraryId)) {
        selected.value.sync = payload.item.sync;
        saved.value.sync = payload.item.sync;
      }
      applyKindlePayload(payload?.kindle);
      device.value = { ...device.value, connected: true };
      picked.value = picked.value.filter(value => value !== id);
      warning = payload?.warning || warning;
      sent += 1;
    } catch (error) {
      failedId.value = id;
      fail(`“${title}” did not send. ${error.message}${sent ? ` ${plural(sent, 'book')} before it did.` : ''}`);
      break;
    }
  }
  sendingId.value = '';
  if (!failedId.value) scanMessage.value = warning || `Sent ${sent === 1 ? `“${books[0].title}”` : plural(sent, 'book')} to the Kindle.`;
}
function sendPicked() {
  return sendBooks(items.value.filter(item => picked.value.includes(item.id)), activeLibraryId.value);
}

const named = books => (books.length === 1 ? `“${books[0].title}”` : plural(books.length, 'book'));
async function deleteFromKindle(books) {
  if (removingId.value || !books.length) return;
  const libraryId = kindleLibrary.value.id;
  const lost = books.filter(book => !isOnShelf(book, items.value));
  const approved = await dialog.value.ask({
    title: `Delete ${named(books)} from the Kindle?`,
    body: [
      'Reading position, highlights and notes on the Kindle go too.',
      !lost.length ? `Your shelf keeps its ${books.length === 1 ? 'copy' : 'copies'}.`
        : `${books.length === 1 ? 'This book is' : lost.length === books.length ? 'These books are' : `${lost.length} of them ${lost.length === 1 ? 'is' : 'are'}`} not on your shelf, so this cannot be undone.`,
      books.some(isKindleFolder) && 'Books from Amazon may come back when the Kindle syncs.',
    ].filter(Boolean).join(' '),
    yes: 'Delete from Kindle', no: 'Keep', danger: true,
  });
  if (!approved) return;
  let deleted = 0;
  try {
    for (const { id, title } of books) {
      removingId.value = id;
      scanMessage.value = `Deleting “${title}” from the Kindle. Keep it plugged in.`;
      try { applyKindlePayload((await libraryApi.removeItemFromKindle(libraryId, id))?.kindle); }
      catch (error) {
        // 404: already gone from the device; the server dropped it from the list.
        if (error.status !== 404 || !error.payload?.kindle) throw new Error(`“${title}” was not deleted. ${error.message}${deleted ? ` ${plural(deleted, 'book')} before it ${deleted === 1 ? 'was' : 'were'}.` : ''}`);
        applyKindlePayload(error.payload.kindle);
      }
      deleted += 1;
    }
    device.value = { ...device.value, connected: true };
    scanMessage.value = `Deleted ${named(books)} from the Kindle.`;
  } catch (error) { fail(error.message); }
  removingId.value = '';
  await reloadShelf(); // refresh the shelf's pair marks
  if (!selected.value) return;
  if (!isShelfId(editingLibraryId.value)) { if (!kindleItems.value.some(item => item.id === saved.value.id)) goBack(); return; }
  const fresh = items.value.find(item => item.id === saved.value.id);
  if (fresh) setSelected(fresh);
}

async function deleteFromShelf(books) {
  if (!books.length || sendingId.value) return;
  const onKindle = books.some(isOnKindle);
  const approved = await dialog.value.ask({
    title: `Delete ${named(books)} from your shelf?`,
    body: `${books.length === 1 ? 'The file is' : 'The files are'} deleted from this computer. This cannot be undone.${onKindle ? ' The copy on the Kindle stays there.' : ''}`,
    yes: 'Delete from shelf', no: 'Keep', danger: true,
  });
  if (!approved) return;
  try {
    for (const { id, title } of books) {
      try { await libraryApi.deleteShelfBook(id); }
      catch (error) { if (error.status !== 404) throw new Error(`“${title}” was not deleted. ${error.message}`); }
      picked.value = picked.value.filter(value => value !== id);
    }
    scanMessage.value = `Deleted ${named(books)} from your shelf.`;
  } catch (error) { fail(error.message); }
  await reloadShelf();
  if (selected.value && !items.value.some(item => item.id === saved.value.id)) goBack();
}

function sourcesSaved(item, count) {
  setSelected({ ...saved.value, ...item });
  replaceVisibleItem(saved.value, editingLibraryId.value);
  if (recheck.value) { recheck.value.saved += count; return nextRecheck(); }
  scanMessage.value = `Saved ${plural(count, 'change')} to “${saved.value.title}”.`;
  history.back();
}

async function save() {
  if (!selected.value || saving.value) return;
  const itemId = selected.value.id;
  const libraryId = editingLibraryId.value;
  saving.value = true;
  scanMessage.value = '';
  try {
    // 207 (saved locally, Kindle sync failed) is a 2xx, so it arrives here as a
    // normal payload with `warning`. A 409 from older servers ("nothing to
    // write") is folded into { item: null, sync: { written: false } }.
    const payload = await libraryApi.saveItemWithSync(libraryId, itemId, selected.value, { sync: true });
    const item = payload.item || await libraryApi.getItem(libraryId, itemId).catch(() => null);
    if (item) {
      replaceVisibleItem(item, libraryId);
      if (isStillEditing(itemId, libraryId)) setSelected(item);
    }
    scanMessage.value = isShelfId(libraryId) ? 'Saved to your shelf.' : libraryApi.describeSaveResult(payload);
  } catch (error) {
    fail(error.message);
  } finally {
    saving.value = false;
  }
}

async function findDetails() {
  if (!selected.value || finding.value) return;
  const itemId = selected.value.id;
  const libraryId = editingLibraryId.value;
  finding.value = true;
  try {
    const payload = await libraryApi.enrichItem(libraryId, itemId);
    const found = changedFields(saved.value, payload.item).length;
    replaceVisibleItem(payload.item, libraryId);
    // Edits typed while looking are kept; the filled gaps show after the next open.
    if (isStillEditing(itemId, libraryId) && !changes.value) setSelected(payload.item);
    scanMessage.value = found ? `Filled ${plural(found, 'missing detail')}.` : 'No missing details could be filled.';
  } catch (error) {
    fail(error.message);
  } finally {
    finding.value = false;
  }
}

// StoryGraph's moods, pace and warnings for the open book, looked up now.
const askingStoryGraph = ref(false);
async function findOnStoryGraph() {
  if (!selected.value || askingStoryGraph.value) return;
  const itemId = selected.value.id;
  const libraryId = editingLibraryId.value;
  askingStoryGraph.value = true;
  try {
    const { item } = await getStoryGraphForItem(libraryId, itemId);
    replaceVisibleItem(item, libraryId);
    if (isStillEditing(itemId, libraryId) && !changes.value) setSelected(item);
    scanMessage.value = `Found “${item.title}” on StoryGraph.`;
  } catch (error) {
    fail(error.message);
  } finally {
    askingStoryGraph.value = false;
  }
}

async function addBooks(event) {
  const files = [...(event.target.files || [])];
  event.target.value = '';
  if (!files.length || !activeLibraryId.value) return;
  addingBooks.value = true;
  scanMessage.value = `Adding ${plural(files.length, 'file')} to your shelf.`;
  try {
    const payload = await libraryApi.addLocalBooks(activeLibraryId.value, files);
    items.value = payload.library?.items || items.value;
    await refreshLibraryList();
    const failed = payload.errors?.length || 0;
    scanMessage.value = `Added ${plural(payload.added.length, 'book')} to your shelf.${payload.added.some(item => item.type === 'comic') ? ' Comics have their own tab.' : ''}${failed ? ` ${libraryApi.describeUploadError({ payload: { error: `${plural(failed, 'file')} left out.`, errors: payload.errors } })}` : ''}`;
  } catch (error) {
    fail(libraryApi.describeUploadError(error));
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

function updateCatalogue() {
  return syncToKindle(preview => dialog.value.ask({
    title: `Update ${preview.changedEntries} entr${preview.changedEntries === 1 ? 'y' : 'ies'} in the Kindle catalogue?`,
    body: `${preview.skippedEntries ? `${plural(preview.skippedEntries, 'book')} could not be matched and will stay as they are. ` : ''}Kindred saves a backup on this computer first.`,
    yes: 'Update catalogue', no: 'Not now',
  }));
}

function openReading(itemIds) {
  const onShelf = items.value.find(item => itemIds.includes(item.id));
  const item = onShelf || kindleItems.value.find(entry => itemIds.includes(entry.id));
  if (item) choose(item, onShelf ? activeLibraryId.value : kindleLibrary.value.id);
}
const { load: loadReading } = useReading();
watch(kindleItems, loadReading); // every scan may bring new progress

onMounted(() => { window.addEventListener('popstate', onHistoryBack); loadLibraries(); loadReading(); });
onBeforeUnmount(() => window.removeEventListener('popstate', onHistoryBack));
</script>

<template>
  <header class="topbar">
    <button type="button" class="brand" aria-label="Kindred, go to your shelf" @click="show('shelf')">
      <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><rect x="3" y="3" width="8" height="20" rx="1.5" fill="currentColor" /><rect x="13.5" y="3.6" width="7" height="19" rx="1.5" transform="rotate(-11 17 23)" fill="none" stroke="currentColor" stroke-width="2" /></svg>
      Kindred
    </button>
    <nav class="places" aria-label="Places">
      <button type="button" :aria-current="view === 'shelf' ? 'page' : undefined" @click="show('shelf')">Shelf <span>{{ items.length }}</span></button>
      <button type="button" :aria-current="view === 'store' ? 'page' : undefined" @click="show('store')">Store</button>
      <button type="button" :aria-current="view === 'foryou' ? 'page' : undefined" @click="show('foryou')">For you</button>
      <button type="button" :aria-current="view === 'reading' ? 'page' : undefined" @click="show('reading')">Reading</button>
      <button type="button" :aria-current="view === 'kindle' ? 'page' : undefined" @click="show('kindle')">Kindle <span v-if="kindleLibrary">{{ kindleItems.length }}</span></button>
    </nav>
    <select v-if="shelves.length > 1" v-model="activeLibraryId" class="k-input shelf-picker" aria-label="Choose a shelf" :disabled="Boolean(selected || sendingId)" @change="picked = []; openLibrary(activeLibraryId)"><option v-for="lib in shelves" :key="lib.id" :value="lib.id">{{ lib.name }} ({{ lib.itemCount }})</option></select>
    <label v-if="['shelf', 'kindle'].includes(view) && !selected" class="searchbox"><Search :size="17" aria-hidden="true" /><input v-model="filter" type="search" :aria-label="view === 'kindle' ? 'Search the Kindle' : 'Search your shelf'" placeholder="Title, author, series or tag"></label>
    <button type="button" class="gear" aria-label="Settings" :aria-current="view === 'settings' ? 'page' : undefined" @click="show('settings')"><Settings :size="20" aria-hidden="true" /></button>
  </header>

  <div role="status"><div v-if="scanMessage && !loadError" class="notice" :class="{ 'is-failed': messageFailed }"><span>{{ scanMessage }}</span><KButton variant="ghost" @click="scanMessage = ''">Dismiss</KButton></div></div>

  <main v-if="loadError" class="column" role="alert">
    <KEmptyState title="Kindred could not load your shelf" :description="loadError"><template #actions><KButton variant="primary" :disabled="loading" @click="loadLibraries">Try again</KButton></template></KEmptyState>
  </main>
  <CompareView v-else-if="selected && comparing" :key="saved.id" :book="saved" :library-id="editingLibraryId" :step="recheck && { index: recheck.index, total: recheck.books.length }" @saved="sourcesSaved" @skip="nextRecheck" @back="goBack" />
  <BookView
    v-else-if="selected"
    :key="selected.id"
    :item="selected"
    :saved="saved"
    :library-id="editingLibraryId"
    :changes="changes"
    :from-shelf="isShelfId(editingLibraryId)"
    :on-shelf="isShelfId(editingLibraryId) || isOnShelf(selected, items)"
    :on-kindle="!isShelfId(editingLibraryId) || isOnKindle(selected)"
    :saving="saving"
    :finding="finding"
    :sending="sendingId === selected.id"
    :removing="Boolean(removingId)"
    :can-delete-from-kindle="Boolean(openKindleCopy)"
    @back="goBack"
    @save="save"
    @undo="selected = clone(saved)"
    @find="findDetails"
    @storygraph="findOnStoryGraph"
    :asking-story-graph="askingStoryGraph"
    @compare="compare"
    @send="sendBooks([saved], editingLibraryId)"
    @delete-from-kindle="deleteFromKindle([openKindleCopy])"
    @delete-from-shelf="deleteFromShelf([saved])"
    @store="findInStore"
    @like="likeInStore"
  />
  <StoreView v-else-if="view === 'store'" :shelf-items="items" :find="storeQuery" :like="storeLike" @arrived="reloadShelf" @settings="show('settings')" @open="item => choose(item, activeLibraryId)" />
  <ForYouView v-else-if="view === 'foryou'" @store="findInStore" @settings="show('settings')" />
  <ReadingView v-else-if="view === 'reading'" :scanning="scanning" :kindle-status="kindleStatus" @open="openReading" @scan="scanKindle" @shelf="show('shelf')" />
  <SettingsView v-else-if="view === 'settings'" />
  <KindleView
    v-else-if="view === 'kindle'"
    :library="kindleLibrary"
    :items="kindleItems"
    :shelf-items="items"
    :status="kindleStatus"
    :search="matchesSearch"
    :searching="Boolean(filter.trim())"
    :scanning="scanning"
    :syncing="syncing"
    :removing-id="removingId"
    @open="item => choose(item, kindleLibrary.id)"
    @delete="deleteFromKindle"
    @scan="scanKindle"
    @sync="updateCatalogue"
    @recheck="startRecheck(kindleItems, kindleLibrary.id)"
  />
  <ShelfView
    v-else-if="activeLibrary"
    v-model:picked="picked"
    :items="items"
    :search="matchesSearch"
    :searching="Boolean(filter.trim())"
    :sending-id="sendingId"
    :failed-id="failedId"
    :kindle-library="kindleLibrary"
    :kindle-items="kindleItems"
    :kindle-status="kindleStatus"
    :adding="addingBooks"
    :importing="goodreadsImporting"
    :enriching="Boolean(enriching)"
    :enrichment-job="enrichmentJob"
    @open="item => choose(item, activeLibraryId)"
    @send="sendPicked"
    @delete="deleteFromShelf(items.filter(item => picked.includes(item.id)))"
    @add="addBooks"
    @import-goodreads="importGoodreads"
    @fill="enrichMissing"
    @recheck="startRecheck(items, activeLibraryId)"
    @store="show('store')"
  />
  <ConfirmDialog ref="dialog" />
</template>
