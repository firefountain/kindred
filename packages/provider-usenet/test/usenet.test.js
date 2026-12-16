import assert from 'node:assert/strict';
import test from 'node:test';
import { createUsenetProvider, formatFromName, mapResult } from '../src/index.js';

const FEED = {
  data: {
    content: [
      { id: 'a', name: '[1/1] "Frank Herbert - Dune.epub" yEnc', size: 500000, posted: 100, complete: true },
      { id: 'b', name: '"Dune password.exe"', size: 5000, posted: 99, complete: true },
      { id: 'c', name: '"Dune sample.epub"', size: 500000, posted: 98, complete: true },
      { id: 'd', name: '"Dune.cbz"', size: 900000, posted: 97, complete: true },
    ],
  },
};

function response(body, status = 200) {
  return { ok: status === 200, status, async json() { return body; }, async arrayBuffer() { return new ArrayBuffer(0); } };
}

test('detects book formats in post names', () => {
  assert.equal(formatFromName('A Book.EPUB'), 'epub');
  assert.equal(formatFromName('notes.txt'), '');
});

test('maps an indexer row to a result', () => {
  const result = mapResult({ id: 'a', name: '[1/1] "Dune.epub" yEnc', size: 1, posted: 0 });
  assert.equal(result.name, 'Dune.epub');
  assert.match(result.nzbUrl, /\/download\/a\.nzb$/);
});

test('search drops junk and non-book rows, keeps epubs', async () => {
  const provider = createUsenetProvider({ fetchImpl: async () => response(FEED) });
  const { results } = await provider.search('dune');
  assert.deepEqual(results.map(item => item.id), ['a']);
});

test('prepare rejects passworded posts and sorts files', async () => {
  let payload = { error: 0, id: 7, has_password: true, files: [] };
  let nzb = true;
  const provider = createUsenetProvider({ key: 'k', fetchImpl: async () => {
    if (nzb) { nzb = false; return { ok: true, status: 200, async arrayBuffer() { return new TextEncoder().encode('<nzb/>').buffer; } }; }
    return response(payload);
  } });
  await assert.rejects(() => provider.prepare('https://x/n.nzb'), /Passworded/);

  payload = {
    error: 0,
    id: 7,
    has_password: false,
    files: [
      { filename: 'cover.jpg' },
      { filename: 'Dune.pdf' },
      { filename: 'Dune.epub' },
    ],
  };
  const prepared = await provider.prepare('https://x/n.nzb');
  assert.equal(prepared.files[0].filename, 'Dune.epub');
  assert.equal(prepared.files.length, 2);
});

test('download returns a verified buffer', async () => {
  const provider = createUsenetProvider({
    key: 'k',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async arrayBuffer() { return new TextEncoder().encode('epub-bytes').buffer; },
    }),
  });
  const file = await provider.download({ filename: 'Dune.epub', download_url: 'https://x/f' });
  assert.equal(file.format, 'EPUB');
  assert.equal(file.buffer.toString(), 'epub-bytes');
  assert.match(file.md5, /^[a-f0-9]{32}$/);
});
