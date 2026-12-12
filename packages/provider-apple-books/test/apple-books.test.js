import assert from 'node:assert/strict';
import test from 'node:test';
import { createAppleBooksPlugin } from '../src/index.js';

const BOOK = {
  kind: 'ebook', trackId: 1, trackName: 'Neuromancer', artistName: 'William Gibson',
  genres: ['High Tech Sci-Fi', 'Books', 'Sci-Fi & Fantasy', 'Science Fiction'],
  description: `<b>SOON TO BE A SERIES</b><br />${'Case was the sharpest data-thief in the matrix. '.repeat(6)}`,
  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/a/9781101146460.jpg/100x100bb.jpg',
};

test('maps a book, dropping the advert, the shop shelves and the tiny cover', async () => {
  let asked;
  const plugin = createAppleBooksPlugin({ fetch: async url => { asked = url; return { ok: true, json: async () => ({ results: [BOOK, { kind: 'audiobook' }] }) }; } });
  const [book, ...rest] = await plugin.search({ title: 'Neuromancer', authors: ['William Gibson'] });
  assert.equal(rest.length, 0);
  assert.equal(asked.searchParams.get('term'), 'Neuromancer William Gibson');
  assert.match(book.metadata.description, /^Case was/);
  assert.deepEqual(book.metadata.tags, ['High Tech Sci-Fi', 'Science Fiction']);
  assert.match(book.metadata.cover.url, /900x1350bb\.jpg$/);
});

test('spaces requests out and reports refusals', async () => {
  const starts = [];
  const plugin = createAppleBooksPlugin({ spacingMs: 40, fetch: async () => { starts.push(Date.now()); return { ok: false, status: 403 }; } });
  const settled = await Promise.allSettled([plugin.search({ title: 'a' }), plugin.search({ title: 'b' })]);
  assert.ok(starts[1] - starts[0] >= 35);
  assert.match(settled[0].reason.message, /status 403/);
  assert.deepEqual(await plugin.search({}), []);
});
