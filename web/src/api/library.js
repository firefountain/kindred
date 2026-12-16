import { ApiError, apiRequest } from './client.js';

// Thin wrappers over the v1 library HTTP API. Everything goes through
// apiRequest so calls honor VITE_API_BASE_URL and raise structured ApiError.

export function listLibraries(options = {}) {
  return apiRequest('/api/v1/libraries', { signal: options.signal, fetch: options.fetch });
}

export function openLibrary(id, { persist = true, ...options } = {}) {
  return apiRequest(`/api/v1/libraries/${id}${persist ? '/open' : ''}`, {
    method: persist ? 'POST' : 'GET',
    signal: options.signal,
    fetch: options.fetch,
  });
}

export function scanKindle(options = {}) {
  return apiRequest('/api/v1/devices/kindle/scan', { method: 'POST', signal: options.signal, fetch: options.fetch });
}

// Move out: copy a shelf book onto the Kindle. Returns { result, item, kindle, warning }.
export function sendItemToKindle(libraryId, itemId, options = {}) {
  return apiRequest(`/api/v1/libraries/${libraryId}/items/${itemId}/send`, { method: 'POST', signal: options.signal, fetch: options.fetch });
}

// Delete a book file from the Kindle. Returns { result, kindle }.
export function removeItemFromKindle(libraryId, itemId, options = {}) {
  return apiRequest(`/api/v1/libraries/${libraryId}/items/${itemId}/device`, { method: 'DELETE', signal: options.signal, fetch: options.fetch });
}

// Delete a book and its file from the shelf.
export const deleteShelfBook = id => apiRequest(`/api/v1/store/items/${id}`, { method: 'DELETE' });

export function saveItem(libraryId, itemId, item, { sync = true, ...options } = {}) {
  return apiRequest(`/api/v1/libraries/${libraryId}/items/${itemId}?sync=${sync}`, {
    method: 'PUT', body: item, signal: options.signal, fetch: options.fetch,
  });
}

export async function getItem(libraryId, itemId, options = {}) {
  const payload = await apiRequest(`/api/v1/libraries/${libraryId}/items`, { signal: options.signal, fetch: options.fetch });
  return (payload?.items || []).find(item => item.id === itemId) || null;
}

// Save an item and normalise the Kindle-sync outcome. The server answers 200
// with `sync.written === false` when the Kindle catalogue has nothing to
// change; older servers answered 409 for the same case. Either way the edit
// is saved locally, so a 409 is folded into a normal result (with item: null,
// meaning the caller should refetch the saved item) rather than an error.
export async function saveItemWithSync(libraryId, itemId, item, options = {}) {
  try {
    return await saveItem(libraryId, itemId, item, options);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
    return {
      item: null,
      sync: { attempted: true, written: false, reason: error.payload?.error || error.message, preview: error.payload?.preview },
    };
  }
}

// Human-readable status line for a saveItemWithSync result.
export function describeSaveResult(payload = {}) {
  const sync = payload?.sync || {};
  if (sync.verified) {
    const n = sync.verifiedEntries || sync.changedEntries || 1;
    return `Saved and verified ${n} catalogue entr${n === 1 ? 'y' : 'ies'} on Kindle.`;
  }
  if (payload?.warning) return payload.warning;
  if (sync.written === false) {
    return `Saved locally; nothing written to Kindle${sync.reason ? ` (${sync.reason})` : ''}.`;
  }
  return 'Saved locally.';
}

// Message for a failed book upload: the server's error plus per-file errors.
export function describeUploadError(error) {
  const payload = error?.payload || {};
  const head = payload.error || error?.message || 'Upload failed.';
  const errors = Array.isArray(payload.errors) ? payload.errors : [];
  if (!errors.length) return head;
  const details = errors.map(entry => `${entry.filename || entry.fileName || 'file'}: ${entry.error || entry.message || 'failed'}`);
  return `${head} ${details.join('; ')}`;
}

export function enrichItem(libraryId, itemId, options = {}) {
  return apiRequest(`/api/v1/libraries/${libraryId}/items/${itemId}/enrich`, {
    method: 'POST', signal: options.signal, fetch: options.fetch,
  });
}

export function inspectBooks(libraryId, files, options = {}) {
  const form = new FormData();
  for (const file of files) form.append('books', file, file.name);
  return apiRequest(`/api/v1/libraries/${libraryId}/books/inspect`, {
    method: 'POST', body: form, signal: options.signal, fetch: options.fetch,
  });
}

export function addLocalBooks(libraryId, files, options = {}) {
  const form = new FormData();
  for (const file of files) form.append('books', file, file.name);
  return apiRequest(`/api/v1/libraries/${libraryId}/books/local`, {
    method: 'POST', body: form, signal: options.signal, fetch: options.fetch,
  });
}

export function addBooks(libraryId, files, metadata, options = {}) {
  const form = new FormData();
  for (const file of files) form.append('books', file, file.name);
  form.append('metadata', JSON.stringify(metadata));
  return apiRequest(`/api/v1/libraries/${libraryId}/books`, {
    method: 'POST', body: form, signal: options.signal, fetch: options.fetch,
  });
}

export function importGoodreads(libraryId, csv, options = {}) {
  return apiRequest(`/api/v1/libraries/${libraryId}/imports/goodreads`, {
    method: 'POST', body: { csv }, signal: options.signal, fetch: options.fetch,
  });
}

export function syncPreview(libraryId, options = {}) {
  return apiRequest(`/api/v1/libraries/${libraryId}/sync-preview`, { method: 'POST', signal: options.signal, fetch: options.fetch });
}

export function syncToKindle(libraryId, options = {}) {
  return apiRequest(`/api/v1/libraries/${libraryId}/sync`, { method: 'POST', signal: options.signal, fetch: options.fetch });
}

export function startEnrichmentJob(libraryId, body = { onlyMissing: true }, options = {}) {
  return apiRequest(`/api/v1/libraries/${libraryId}/enrichment-jobs`, {
    method: 'POST', body, signal: options.signal, fetch: options.fetch,
  });
}

export function getJob(id, options = {}) {
  return apiRequest(`/api/v1/jobs/${id}`, { signal: options.signal, fetch: options.fetch });
}

// Returns { series, author, similar }, or { off: true } when Open Library is switched off.
export function getRecommendations(libraryId, itemId) {
  return apiRequest(`/api/v1/libraries/${libraryId}/items/${itemId}/recommendations`);
}

// Suggestions from every book. `start` begins looking up the ones not known yet.
export function getSuggestions(start = false) {
  return apiRequest('/api/v1/recommendations', { method: 'POST', body: { start } });
}

// How far along each book is, with totals for the Reading page.
export const getReading = () => apiRequest('/api/v1/reading');
export function setReading(libraryId, itemId, percent) {
  return apiRequest(`/api/v1/libraries/${libraryId}/items/${itemId}/reading`, { method: 'PUT', body: { percent } });
}

export function getStorygraphSimilar(moods, options = {}) {
  const query = (moods || []).slice(0, 3).join(',');
  return apiRequest(`/api/v1/store/storygraph/similar?moods=${encodeURIComponent(query)}`, { signal: options.signal, fetch: options.fetch });
}
