import assert from 'node:assert/strict';
import test from 'node:test';
import { apiRequest, isAbortError } from '../src/api/client.js';
import { describeSaveResult, describeUploadError, getItem, saveItemWithSync } from '../src/api/library.js';

function jsonResponse(payload, options = {}) {
  return {
    ok: options.ok ?? true,
    status: options.status ?? 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    async json() { return payload; },
  };
}

test('apiRequest preserves AbortError identity', async () => {
  await assert.rejects(
    () => apiRequest('/api/v1/libraries', {
      fetch: async () => { throw new DOMException('aborted', 'AbortError'); },
    }),
    error => {
      assert.equal(error.name, 'AbortError');
      assert.ok(isAbortError(error));
      return true;
    },
  );
});

test('apiRequest still wraps real network failures', async () => {
  await assert.rejects(
    () => apiRequest('/api/v1/libraries', { fetch: async () => { throw new TypeError('Failed to fetch'); } }),
    error => error.code === 'NETWORK_ERROR' && !isAbortError(error),
  );
});

test('saveItemWithSync returns 200 no-write payloads unchanged', async () => {
  const payload = { item: { id: 'a' }, sync: { written: false, reason: 'No catalogue changes.' } };
  const result = await saveItemWithSync('lib_1', 'a', { id: 'a' }, { fetch: async () => jsonResponse(payload) });
  assert.deepEqual(result, payload);
  assert.equal(describeSaveResult(result), 'Saved locally; nothing written to Kindle (No catalogue changes.).');
});

test('saveItemWithSync folds a legacy 409 into a saved-locally result', async () => {
  const result = await saveItemWithSync('lib_1', 'a', { id: 'a' }, {
    fetch: async () => jsonResponse({ error: 'Nothing was written.' }, { ok: false, status: 409 }),
  });
  assert.equal(result.item, null);
  assert.equal(result.sync.written, false);
  assert.match(describeSaveResult(result), /^Saved locally; nothing written to Kindle/);
});

test('saveItemWithSync rethrows other errors', async () => {
  await assert.rejects(
    () => saveItemWithSync('lib_1', 'a', {}, { fetch: async () => jsonResponse({ error: 'gone' }, { ok: false, status: 404 }) }),
    error => error.status === 404,
  );
});

test('describeSaveResult covers verified, 207 warning and plain saves', () => {
  assert.equal(describeSaveResult({ sync: { verified: true, verifiedEntries: 2 } }), 'Saved and verified 2 catalogue entries on Kindle.');
  assert.equal(describeSaveResult({ warning: 'Kindle sync failed', sync: { written: false } }), 'Kindle sync failed');
  assert.equal(describeSaveResult({ sync: { attempted: false } }), 'Saved locally.');
});

test('getItem finds the item in its library', async () => {
  let url;
  const item = await getItem('lib_local', 'b', {
    fetch: async requestUrl => { url = requestUrl; return jsonResponse({ items: [{ id: 'a' }, { id: 'b', title: 'B' }] }); },
  });
  assert.equal(url, '/api/v1/libraries/lib_local/items');
  assert.equal(item.title, 'B');
});

test('describeUploadError lists per-file errors from a 422', async () => {
  await assert.rejects(
    () => apiRequest('/api/v1/libraries/lib_1/books', {
      method: 'POST',
      fetch: async () => jsonResponse({
        error: 'No books were added.',
        added: [],
        errors: [{ filename: 'a.epub', error: 'MTP busy' }, { filename: 'b.pdf', error: 'too large' }],
      }, { ok: false, status: 422 }),
    }),
    error => {
      assert.equal(describeUploadError(error), 'No books were added. a.epub: MTP busy; b.pdf: too large');
      return true;
    },
  );
});

test('sendItemToKindle and removeItemFromKindle hit the device routes', async () => {
  const { sendItemToKindle, removeItemFromKindle } = await import('../src/api/library.js');
  const seen = [];
  const fakeFetch = async (url, init = {}) => {
    seen.push([init.method || 'GET', String(url)]);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  await sendItemToKindle('lib_local', 'b1', { fetch: fakeFetch });
  await removeItemFromKindle('lib_k', 'k1', { fetch: fakeFetch });
  assert.deepEqual(seen.map(([method, url]) => [method, url.replace(/^https?:\/\/[^/]+/, '')]), [
    ['POST', '/api/v1/libraries/lib_local/items/b1/send'],
    ['DELETE', '/api/v1/libraries/lib_k/items/k1/device'],
  ]);
});
