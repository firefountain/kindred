import { computed, getCurrentInstance, onUnmounted, ref, toRaw } from 'vue';
import * as libraryApi from '../api/library.js';

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(toRaw(value)));
}

// Shared library/device state plus every v1 API action. One instance is created
// per mounted component tree; App owns it and passes slices to children.
// `options.api` lets tests inject a fake API module.
export function useLibrary(options = {}) {
  const api = options.api || libraryApi;
  const libraries = ref([]);
  const activeLibraryId = ref('');
  const activeLibrary = ref(null);
  const items = ref([]);
  const device = ref({ connected: false });
  const loading = ref(false); // opening a library
  const scanning = ref(false); // scanning the Kindle over MTP
  const loadError = ref('');
  const syncing = ref(false);
  const goodreadsImporting = ref(false);
  const scanMessage = ref('');
  // The last message that reported a failure; any newer message clears the state.
  const failedMessage = ref('');
  const messageFailed = computed(() => Boolean(scanMessage.value) && scanMessage.value === failedMessage.value);
  function fail(message) { scanMessage.value = message; failedMessage.value = message; }
  const enrichmentJob = ref(null);
  // The Kindle view: what was on the device at the last scan. Kept separate
  // from the shelf (the local library on screen) so the two never mix.
  const kindleLibrary = ref(null);
  const kindleItems = ref([]);
  const shelves = computed(() => libraries.value.filter(library => library.kind === 'local'));

  const enriching = computed(() =>
    enrichmentJob.value && ['queued', 'running'].includes(enrichmentJob.value.status));

  let pollTimer = null;
  let unmounted = false;
  // Monotonic counter: only the most recent open()/scan() may apply items, so
  // a slow response for a library the user already left cannot clobber the
  // one they switched to.
  let openSequence = 0;

  function applyLibraryPayload(payload) {
    activeLibrary.value = payload.library;
    if (payload.library?.id) activeLibraryId.value = payload.library.id;
    items.value = payload.items || [];
    device.value = payload.device || { connected: false };
  }

  function replaceItem(item) {
    const next = clone(item);
    const index = items.value.findIndex(entry => entry.id === next.id);
    if (index >= 0) items.value[index] = next;
    return next;
  }

  async function loadLibraries() {
    loadError.value = '';
    try {
      const payload = await api.listLibraries();
      libraries.value = payload.libraries || [];
      activeLibraryId.value = shelves.value[0]?.id || '';
    } catch (error) {
      loadError.value = `Could not load libraries: ${error.message}`;
      fail(loadError.value);
      return;
    }
    await Promise.all([
      activeLibraryId.value ? open(activeLibraryId.value, false) : null,
      loadKindle(),
    ]);
  }

  // Most recently scanned device library, if the Kindle was ever scanned.
  function latestKindleLibrary() {
    return libraries.value
      .filter(library => library.kind && library.kind !== 'local')
      .sort((a, b) => String(b.lastScannedAt || b.updatedAt || '').localeCompare(String(a.lastScannedAt || a.updatedAt || '')))[0] || null;
  }

  async function loadKindle() {
    const latest = latestKindleLibrary();
    if (!latest) { kindleLibrary.value = null; kindleItems.value = []; return; }
    try {
      const payload = await api.openLibrary(latest.id, { persist: false });
      kindleLibrary.value = payload.library;
      kindleItems.value = payload.items || [];
    } catch (error) {
      fail(error.message);
    }
  }

  // Apply a Kindle library payload returned by send/remove/scan.
  function applyKindlePayload(payload) {
    if (!payload?.library) return;
    kindleLibrary.value = payload.library;
    kindleItems.value = payload.items || [];
  }

  function replaceKindleItem(item) {
    const next = clone(item);
    const index = kindleItems.value.findIndex(entry => entry.id === next.id);
    if (index >= 0) kindleItems.value[index] = next;
    return next;
  }

  async function refreshLibraryList() {
    const payload = await api.listLibraries();
    libraries.value = payload.libraries || [];
  }

  async function open(id, persist = true) {
    if (!id) return;
    const request = ++openSequence;
    loading.value = true;
    try {
      const payload = await api.openLibrary(id, { persist });
      if (request !== openSequence) return null;
      activeLibraryId.value = id;
      activeLibrary.value = payload.library;
      items.value = payload.items || [];
      device.value = payload.device || { connected: false };
      return payload;
    } catch (error) {
      if (request === openSequence) {
        fail(error.message);
        // Keep the picker in step with the library whose items are shown.
        if (activeLibrary.value?.id) activeLibraryId.value = activeLibrary.value.id;
      }
    } finally {
      if (request === openSequence) loading.value = false;
    }
  }

  async function scan() {
    if (scanning.value) return;
    scanning.value = true;
    scanMessage.value = 'Scanning the Kindle. Keep it awake and plugged in.';
    try {
      const payload = await api.scanKindle();
      // The scan fills the Kindle view; the shelf on screen is left alone.
      kindleLibrary.value = payload.library;
      kindleItems.value = payload.items || [];
      device.value = payload.device || { connected: true };
      await refreshLibraryList().catch(() => {});
      scanMessage.value = `Scan finished. ${kindleItems.value.length} item${kindleItems.value.length === 1 ? '' : 's'} on the Kindle.`;
    } catch (error) {
      fail(error.message);
    } finally {
      scanning.value = false;
    }
  }

  async function importGoodreads(csv) {
    goodreadsImporting.value = true;
    scanMessage.value = 'Importing from Goodreads.';
    const libraryId = activeLibraryId.value;
    try {
      const payload = await api.importGoodreads(libraryId, csv);
      // Don't overwrite another library's items if the user switched meanwhile.
      if (activeLibraryId.value === libraryId) {
        items.value = payload.library.items || [];
        activeLibrary.value = payload.library.library;
      }
      const { matched, unmatched } = payload.summary;
      scanMessage.value = `Imported from Goodreads. ${matched} matched, ${unmatched} not on your shelf.`;
      await refreshLibraryList().catch(() => {});
    } catch (error) {
      fail(error.message);
    } finally {
      goodreadsImporting.value = false;
    }
  }

  // Writes the Kindle view's edited metadata into metadata.calibre on the device.
  async function syncToKindle(confirmChange) {
    const kindleId = kindleLibrary.value?.id;
    if (!kindleId || syncing.value) return;
    syncing.value = true;
    scanMessage.value = 'Checking what would change in the Kindle catalogue.';
    try {
      const previewPayload = await api.syncPreview(kindleId);
      const preview = previewPayload.preview;
      if (!preview.changedEntries) {
        scanMessage.value = `The Kindle catalogue is already up to date.${preview.skippedEntries ? ` ${preview.skippedEntries} could not be matched.` : ''}`;
        return;
      }
      const approved = await confirmChange(preview);
      if (!approved) { scanMessage.value = 'The Kindle catalogue was not changed.'; return; }
      scanMessage.value = 'Updating the Kindle catalogue. Keep the Kindle awake and plugged in.';
      const payload = await api.syncToKindle(kindleId);
      if (!payload.result.verified) throw new Error('The Kindle did not verify the written catalogue.');
      scanMessage.value = `Updated and checked ${payload.result.changedEntries} entr${payload.result.changedEntries === 1 ? 'y' : 'ies'} in the Kindle catalogue. Titles shown on the Kindle itself stay the same.`;
      await refreshLibraryList().catch(() => {});
    } catch (error) {
      fail(error.message);
    } finally {
      syncing.value = false;
    }
  }

  function stopPolling() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  }

  async function pollJob(id) {
    if (unmounted) return;
    try {
      const payload = await api.getJob(id);
      enrichmentJob.value = payload.job;
      if (['queued', 'running'].includes(payload.job.status)) {
        if (unmounted) return;
        pollTimer = setTimeout(() => pollJob(id), 800);
        return;
      }
      await open(activeLibraryId.value, false);
    } catch (error) {
      // Stop the loop on failure instead of recursing forever, and mark the
      // job failed so the UI does not show it as running indefinitely.
      stopPolling();
      enrichmentJob.value = { ...(enrichmentJob.value || { id }), status: 'failed', error: error.message };
      fail(error.message);
    }
  }

  async function enrichMissing() {
    if (!activeLibraryId.value || enriching.value) return;
    try {
      const payload = await api.startEnrichmentJob(activeLibraryId.value, { onlyMissing: true });
      enrichmentJob.value = payload.job;
      pollJob(payload.job.id);
    } catch (error) {
      fail(error.message);
    }
  }

  if (getCurrentInstance()) onUnmounted(() => { unmounted = true; stopPolling(); });

  return {
    libraries, shelves, activeLibraryId, activeLibrary, items, device, kindleLibrary, kindleItems,
    loading, scanning, loadError, syncing, goodreadsImporting, scanMessage, messageFailed, fail, enrichmentJob, enriching,
    clone, applyLibraryPayload, applyKindlePayload, replaceItem, replaceKindleItem,
    loadLibraries, refreshLibraryList, open, scan, loadKindle,
    importGoodreads, syncToKindle, enrichMissing,
  };
}
