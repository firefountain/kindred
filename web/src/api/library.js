import { apiRequest } from './client.js';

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

export function saveItem(libraryId, itemId, item, { sync = true, ...options } = {}) {
  return apiRequest(`/api/v1/libraries/${libraryId}/items/${itemId}?sync=${sync}`, {
    method: 'PUT', body: item, signal: options.signal, fetch: options.fetch,
  });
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
