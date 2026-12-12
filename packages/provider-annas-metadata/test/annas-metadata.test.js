import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAnnasSearchUrl,
  createAnnasMetadataPlugin,
  mapAnnasRecord,
  parseAnnasMetadata,
} from '../src/index.js';

// A representative (trimmed) Anna's search result block.
const HTML = `
<div class="results">
  <a href="/md5/deadbeefdeadbeefdeadbeefdeadbeef" class="js-vim-focus custom-a">
    <div><img src="https://images.annas.example/cover.jpg"></div>
    <div class="text-xs text-gray-500">English [en] · EPUB · 1.4MB · Crown, 2006</div>
    <h3 class="font-bold">World War Z</h3>
    <div class="italic">Max Brooks</div>
    <div class="text-sm text-gray-500">Crown Publishing, 2006</div>
  </a>
  <a href="/md5/0000000000000000000000000000beef" class="custom-a">
    <div class="text-xs">German [de] · PDF</div>
    <h3>Irrelevant Edition</h3>
    <div class="italic">Someone Else</div>
  </a>
</div>`;

test('builds an ISBN-or-title query', () => {
  assert.equal(buildAnnasSearchUrl({ isbn: '978-0-307-35193-7' }).searchParams.get('q'), '9780307351937');
  assert.equal(
    buildAnnasSearchUrl({ title: 'World War Z', authors: ['Max Brooks'] }).searchParams.get('q'),
    'World War Z Max Brooks',
  );
});

test('parses bibliographic fields and never captures download handles', () => {
  const records = parseAnnasMetadata(HTML);
  assert.equal(records.length, 2);
  assert.equal(records[0].title, 'World War Z');
  assert.equal(records[0].author, 'Max Brooks');
  assert.equal(records[0].language, 'en');
  assert.equal(records[0].cover, 'https://images.annas.example/cover.jpg');
  // No md5 / download URL should survive anywhere in the parsed output.
  assert.equal(JSON.stringify(records).includes('md5'), false);
  assert.equal(JSON.stringify(records).includes('deadbeef'), false);
});

test('maps to a metadata plugin result with no download handle in the id', () => {
  const [record] = parseAnnasMetadata(HTML);
  const mapped = mapAnnasRecord(record, 0);
  assert.equal(mapped.providerId, 'annas-metadata');
  assert.equal(mapped.metadata.title, 'World War Z');
  assert.deepEqual(mapped.metadata.authors, ['Max Brooks']);
  assert.equal(mapped.metadata.cover.url, 'https://images.annas.example/cover.jpg');
  assert.equal(mapped.id.includes('deadbeef'), false);
});

test('search returns metadata-only results and degrades on a challenge', async () => {
  const ok = createAnnasMetadataPlugin({ fetch: async () => ({ ok: true, text: async () => HTML }) });
  const results = await ok.search({ title: 'World War Z' });
  assert.equal(results.length, 2);
  assert.equal(results[0].metadata.title, 'World War Z');
  assert.equal(ok.id, 'annas-metadata');
  assert.equal(ok.priority, 400);

  const gated = createAnnasMetadataPlugin({ fetch: async () => ({ ok: false, status: 403, text: async () => 'DDoS-Guard' }) });
  assert.deepEqual(await gated.search({ title: 'x' }), []);
});
