import assert from 'node:assert/strict';
import test from 'node:test';
import { enrichLibraryItem, searchMetadataForItem, plainText, cleanLookupTitle } from '../src/enrichment.js';

function jsonResponse(payload) {
  return {
    ok: true,
    status: 200,
    async json() { return payload; },
  };
}

function stubFetch() {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const host = new URL(String(url)).host;
    if (host.includes('openlibrary.org')) {
      return jsonResponse({
        docs: [{
          key: '/works/dune',
          title: 'Dune',
          author_name: ['Frank Herbert'],
          publisher: ['Chilton'],
          first_publish_year: 1965,
          language: ['eng'],
          subject: ['Science fiction', 'Desert'],
          cover_i: 123,
        }],
      });
    }
    if (host.includes('googleapis.com')) {
      return jsonResponse({
        items: [{
          id: 'gb-1',
          volumeInfo: {
            title: 'Dune',
            authors: ['Frank Herbert'],
            description: '<p>A desert planet saga.</p>',
            language: 'en',
            categories: ['Fiction'],
            imageLinks: { large: 'http://books.google.com/dune.jpg' },
          },
        }],
      });
    }
    if (host.includes('crossref.org')) return jsonResponse({ message: { items: [] } });
    if (host.includes('loc.gov')) return jsonResponse({ results: [] });
    return jsonResponse({});
  };
  return () => { globalThis.fetch = original; };
}

test('plainText strips markup', () => {
  assert.equal(plainText('<p>Hello<br/>world &amp; more</p>'), 'Hello\nworld & more');
});

test('cleanLookupTitle strips extensions and duplicate chunks', () => {
  assert.equal(cleanLookupTitle('Dune.epub'), 'Dune');
  assert.equal(cleanLookupTitle('Dune - Dune'), 'Dune');
});

test('enrichLibraryItem fills only missing fields', async t => {
  const restore = stubFetch();
  t.after(restore);

  const item = {
    id: 'b1',
    type: 'book',
    title: 'Dune',
    authors: ['Frank Herbert'],
    publisher: '',
    language: '',
    description: '',
    coverUrl: '',
    tags: [],
    metadataSource: {},
  };

  const enriched = await enrichLibraryItem(item);

  assert.equal(enriched.title, 'Dune');
  assert.deepEqual(enriched.authors, ['Frank Herbert']);
  assert.match(enriched.language, /^(en|eng)$/);
  assert.match(enriched.coverUrl, /dune\.jpg|covers\.openlibrary/);
  assert.match(enriched.description, /desert planet saga/);
  assert.ok(enriched.tags.length > 0);
  assert.ok(enriched.metadataSource.language);
  assert.ok(enriched.metadataMatch.sources.length > 0);
});

test('enrichLibraryItem preserves existing values', async t => {
  const restore = stubFetch();
  t.after(restore);

  const item = {
    id: 'b2',
    type: 'book',
    title: 'Dune',
    authors: ['Frank Herbert'],
    publisher: 'My Publisher',
    language: 'xx',
    description: 'My description',
    coverUrl: 'https://example.test/cover.jpg',
    tags: ['mine'],
    metadataSource: { publisher: 'manual' },
  };

  const enriched = await enrichLibraryItem(item);

  assert.equal(enriched.publisher, 'My Publisher');
  assert.equal(enriched.description, 'My description');
  assert.equal(enriched.coverUrl, 'https://example.test/cover.jpg');
  assert.deepEqual(enriched.tags, ['mine']);
  assert.equal(enriched.metadataSource.publisher, 'manual');
});

test('enrichLibraryItem leaves non-books untouched', async t => {
  stubFetch();
  t.after(() => {});
  const item = { id: 'p1', type: 'periodical', title: 'Magazine' };
  const enriched = await enrichLibraryItem(item);
  assert.equal(enriched, item);
});

test('searchMetadataForItem ranks matching candidates', async t => {
  const restore = stubFetch();
  t.after(restore);
  const result = await searchMetadataForItem({ title: 'Dune', authors: ['Frank Herbert'] });
  assert.ok(result.items.length > 0);
  assert.ok(result.items[0].score >= 55);
  assert.ok(result.providers.includes('Open Library'));
});

test('metadata cache is a bounded LRU', async () => {
  const { __metadataCacheForTests: cache } = await import('../src/enrichment.js');
  cache.clear();
  for (let index = 0; index < cache.max + 50; index += 1) cache.set(`k${index}`, index);
  assert.equal(cache.size(), cache.max);
  assert.equal(cache.get('k0'), undefined);
  assert.equal(cache.get(`k${cache.max + 49}`), cache.max + 49);
  assert.equal(cache.get('stale', Date.now()), undefined);
  cache.set('old', 1, Date.now() - 31 * 60_000);
  assert.equal(cache.get('old'), undefined);
  cache.clear();
});

test('enrichLibraryItem never mixes publisher, language and ISBN from different editions', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async url => {
    const { host, pathname } = new URL(String(url));
    if (host.includes('openlibrary.org')) return jsonResponse(pathname.endsWith('editions.json')
      ? { entries: [{ key: '/books/OL1M', title: 'Emma', isbn_13: ['9780141439587'], languages: [{ key: '/languages/eng' }] }] }
      : { docs: [{ key: '/works/OL1W', title: 'Emma', author_name: ['Jane Austen'], publisher: ['Norma', 'Penguin'], language: ['spa', 'eng'], isbn: ['9780141439587'] }] });
    if (host.includes('googleapis.com')) return jsonResponse({ items: [{ id: 'g', volumeInfo: { title: 'Emma', authors: ['Jane Austen'], publisher: 'Alma', language: 'es', industryIdentifiers: [{ type: 'ISBN_13', identifier: '9780307351937' }] } }] });
    return jsonResponse({ message: { items: [] }, results: [] });
  };
  // A fresh module: the shared service keeps the first fetch it was given.
  const { enrichLibraryItem } = await import('../src/enrichment.js?editions');
  const book = { id: 'e', type: 'book', title: 'Emma', authors: ['Austen, Jane'], metadataSource: {} };
  const fresh = await enrichLibraryItem(book);
  assert.ok([['9780141439587', 'en', ''], ['9780307351937', 'es', 'Alma']].some(edition => edition.join() === [fresh.isbn, fresh.language, fresh.publisher || ''].join()));
  // A book that already names its edition gets nothing from another one.
  const known = await enrichLibraryItem({ ...book, id: 'f', isbn: '9780141439587' });
  assert.equal(known.publisher || '', '');
  assert.equal(known.language, 'en');
});
