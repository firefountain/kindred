import { computed, onUnmounted, ref, toRaw } from 'vue';
import * as api from '../api/library.js';

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(toRaw(value)));
}

// Shared library/device state plus every v1 API action. One instance is created
// per mounted component tree; App owns it and passes slices to children.
export function useLibrary() {
  const libraries = ref([]);
  const activeLibraryId = ref('');
  const activeLibrary = ref(null);
  const items = ref([]);
  const device = ref({ connected: false });
  const loading = ref(false);
  const syncing = ref(false);
  const goodreadsImporting = ref(false);
  const scanMessage = ref('');
  const enrichmentJob = ref(null);

  const enriching = computed(() =>
    enrichmentJob.value && ['queued', 'running'].includes(enrichmentJob.value.status));

  let pollTimer = null;
  let unmounted = false;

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
    const payload = await api.listLibraries();
    libraries.value = payload.libraries || [];
    activeLibraryId.value = payload.activeLibraryId || libraries.value[0]?.id || '';
    if (activeLibraryId.value) await open(activeLibraryId.value, false);
  }

  async function refreshLibraryList() {
    const payload = await api.listLibraries();
    libraries.value = payload.libraries || [];
  }

  async function open(id, persist = true) {
    if (!id) return;
    loading.value = true;
    try {
      const payload = await api.openLibrary(id, { persist });
      activeLibraryId.value = id;
      activeLibrary.value = payload.library;
      items.value = payload.items || [];
      device.value = payload.device || { connected: false };
      return payload;
    } catch (error) {
      scanMessage.value = error.message;
    } finally {
      loading.value = false;
    }
  }

  async function scan() {
    loading.value = true;
    scanMessage.value = 'Opening Kindle over MTP…';
    try {
      const payload = await api.scanKindle();
      applyLibraryPayload(payload);
      device.value = payload.device || { connected: true };
      await refreshLibraryList();
      scanMessage.value = '';
    } catch (error) {
      scanMessage.value = error.message;
    } finally {
      loading.value = false;
    }
  }

  async function importGoodreads(csv) {
    goodreadsImporting.value = true;
    scanMessage.value = 'Importing Goodreads shelves and reading data…';
    try {
      const payload = await api.importGoodreads(activeLibraryId.value, csv);
      items.value = payload.library.items || [];
      activeLibrary.value = payload.library.library;
      const { matched, unmatched } = payload.summary;
      scanMessage.value = `Goodreads imported: ${matched} matched, ${unmatched} unmatched.`;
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
      await refreshLibraryList();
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
      // Stop the loop on failure instead of recursing forever.
      stopPolling();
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

  onUnmounted(() => { unmounted = true; stopPolling(); });

  return {
    libraries, activeLibraryId, activeLibrary, items, device,
    loading, syncing, goodreadsImporting, scanMessage, enrichmentJob, enriching,
    clone, applyLibraryPayload, replaceItem,
    loadLibraries, refreshLibraryList, open, scan,
    importGoodreads, syncToKindle, enrichMissing,
  };
}
