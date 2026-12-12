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
  const enrichmentJob = ref(null);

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
      const local = libraries.value.find(library => library.kind === 'local');
      activeLibraryId.value = local?.id || payload.activeLibraryId || libraries.value[0]?.id || '';
    } catch (error) {
      loadError.value = `Could not load libraries: ${error.message}`;
      scanMessage.value = loadError.value;
      return;
    }
    if (activeLibraryId.value) await open(activeLibraryId.value, false);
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
        scanMessage.value = error.message;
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
    scanMessage.value = 'Opening Kindle over MTP…';
    try {
      const payload = await api.scanKindle();
      // The Kindle is a sync target now: keep the local shelf on screen and
      // just record the device state from the scan.
      openSequence += 1;
      loading.value = false;
      await refreshLibraryList();
      const local = libraries.value.find(library => library.kind === 'local');
      if (local) await open(local.id, false);
      device.value = payload.device || { connected: true };
      scanMessage.value = '';
    } catch (error) {
      scanMessage.value = error.message;
    } finally {
      scanning.value = false;
    }
  }

  async function importGoodreads(csv) {
    goodreadsImporting.value = true;
    scanMessage.value = 'Importing Goodreads shelves and reading data…';
    const libraryId = activeLibraryId.value;
    try {
      const payload = await api.importGoodreads(libraryId, csv);
      // Don't overwrite another library's items if the user switched meanwhile.
      if (activeLibraryId.value === libraryId) {
        items.value = payload.library.items || [];
        activeLibrary.value = payload.library.library;
      }
      const { matched, unmatched } = payload.summary;
      scanMessage.value = `Goodreads imported: ${matched} matched, ${unmatched} unmatched.`;
      await refreshLibraryList().catch(() => {});
    } catch (error) {
      scanMessage.value = error.message;
    } finally {
      goodreadsImporting.value = false;
    }
  }

  async function syncToKindle(confirmChange) {
    if (!activeLibraryId.value || syncing.value) return;
    syncing.value = true;
    scanMessage.value = 'Preparing Calibre catalogue sync preview…';
    try {
      const previewPayload = await api.syncPreview(activeLibraryId.value);
      const preview = previewPayload.preview;
      if (!preview.changedEntries) {
        scanMessage.value = `Nothing to sync. ${preview.skippedEntries || 0} unmatched Calibre entries.`;
        return;
      }
      const approved = confirmChange(preview);
      if (!approved) { scanMessage.value = 'Kindle metadata sync cancelled.'; return; }
      scanMessage.value = 'Writing and verifying metadata.calibre on Kindle…';
      const payload = await api.syncToKindle(activeLibraryId.value);
      if (!payload.result.verified) throw new Error('The Kindle did not verify the written catalogue.');
      scanMessage.value = `Verified ${payload.result.changedEntries} Calibre catalogue changes on Kindle. Kindle display metadata is unchanged.`;
      await refreshLibraryList().catch(() => {});
    } catch (error) {
      scanMessage.value = error.message;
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
      scanMessage.value = error.message;
    }
  }

  async function enrichMissing() {
    if (!activeLibraryId.value || enriching.value) return;
    try {
      const payload = await api.startEnrichmentJob(activeLibraryId.value, { onlyMissing: true });
      enrichmentJob.value = payload.job;
      pollJob(payload.job.id);
    } catch (error) {
      scanMessage.value = error.message;
    }
  }

  if (getCurrentInstance()) onUnmounted(() => { unmounted = true; stopPolling(); });

  return {
    libraries, activeLibraryId, activeLibrary, items, device,
    loading, scanning, loadError, syncing, goodreadsImporting, scanMessage, enrichmentJob, enriching,
    clone, applyLibraryPayload, replaceItem,
    loadLibraries, refreshLibraryList, open, scan,
    importGoodreads, syncToKindle, enrichMissing,
  };
}
