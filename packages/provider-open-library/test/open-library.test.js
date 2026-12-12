import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildOpenLibrarySearchUrl,
  calculateConfidence,
  cleanDescription,
  createOpenLibraryPlugin,
  mapOpenLibraryDocument,
  pickEdition,
} from '../src/index.js';

const DOCUMENT = {
  key: '/works/OL123W',
  title: 'World War Z',
  author_name: ['Max Brooks'],
  author_key: ['OL123A'],
  first_publish_year: 2006,
  publisher: ['Crown'],
  language: ['eng'],
  isbn: ['0307346609', '9780307351937'],
  subject: ['Horror', 'Zombies'],
  cover_i: 12345,
  edition_key: ['OL456M'],
};

test('builds ISBN-first search URLs', () => {
  const url = buildOpenLibrarySearchUrl({
    isbn: '978-0-307-35193-7',
    title: 'Ignored because ISBN is stronger',
  });

  assert.equal(url.pathname, '/search.json');
  assert.equal(url.searchParams.get('isbn'), '9780307351937');
  assert.equal(url.searchParams.has('title'), false);
  assert.equal(url.searchParams.get('limit'), '10');
});

test('falls back to title and author', () => {
  const url = buildOpenLibrarySearchUrl({
    title: 'World War Z',
    authors: ['Max Brooks'],
    language: 'en-US',
  });

  assert.equal(url.searchParams.get('title'), 'World War Z');
  assert.equal(url.searchParams.get('author'), 'Max Brooks');
  assert.equal(url.searchParams.get('lang'), 'en');
});

test('maps Open Library documents into Kindred metadata', () => {
  const result = mapOpenLibraryDocument(DOCUMENT);

  assert.equal(result.providerId, 'openLibrary');
  assert.equal(result.metadata.title, 'World War Z');
  assert.deepEqual(result.metadata.authors, ['Max Brooks']);
  assert.equal(result.metadata.isbn, '9780307351937');
  assert.equal(result.metadata.identifiers.openLibraryWork, 'OL123W');
  assert.equal(result.metadata.identifiers.openLibraryEdition, 'OL456M');
  assert.equal(
    result.metadata.cover.url,
    'https://covers.openlibrary.org/b/id/12345-L.jpg?default=false',
  );
});

test('calculates stronger confidence for richer records', () => {
  assert.ok(calculateConfidence(DOCUMENT) > calculateConfidence({
    title: 'World War Z',
  }));
});

test('searches with identified requests and returns mapped results', async () => {
  let capturedUrl;
  let capturedOptions;

  const plugin = createOpenLibraryPlugin({
    application: 'Kindred',
    contact: 'kindred@example.test',
    fetch: async (url, options) => {
      capturedUrl ??= url; // the search; edition and description requests follow
      capturedOptions = options;
      return {
        ok: true,
        async json() {
          return { docs: [DOCUMENT] };
        },
      };
    },
  });

  const results = await plugin.search({
    title: 'World War Z',
    authors: ['Max Brooks'],
  });

  assert.equal(results.length, 1);
  assert.equal(results[0].metadata.title, 'World War Z');
  assert.equal(capturedOptions.headers['User-Agent'], 'Kindred (kindred@example.test)');
  assert.equal(capturedOptions.headers.email, 'kindred@example.test');
  assert.equal(capturedUrl.searchParams.get('title'), 'World War Z');
});

test('reports non-success responses clearly', async () => {
  const plugin = createOpenLibraryPlugin({
    fetch: async () => ({
      ok: false,
      status: 429,
    }),
  });

  await assert.rejects(
    () => plugin.search({ title: 'World War Z' }),
    /status 429/,
  );
});

test('enrich returns the best first result', async () => {
  const plugin = createOpenLibraryPlugin({
    fetch: async () => ({
      ok: true,
      async json() {
        return { docs: [DOCUMENT] };
      },
    }),
  });

  const result = await plugin.enrich({
    metadata: {
      title: 'World War Z',
      authors: ['Max Brooks'],
    },
  });

  assert.equal(result.metadata.publisher, 'Crown');
});

test('prefers the queried ISBN when the document lists it', () => {
  const doc = { ...DOCUMENT, isbn: ['9780307351937', '0307346609', '9780307346605'] };
  assert.equal(mapOpenLibraryDocument(doc, { queryIsbn: '0-307-34660-9' }).metadata.isbn, '0307346609');
  assert.equal(mapOpenLibraryDocument(doc, { queryIsbn: '9780307346605' }).metadata.isbn, '9780307346605');
  assert.equal(mapOpenLibraryDocument(doc).metadata.isbn, '9780307351937');
  // Invalid ISBNs in the list are skipped.
  assert.equal(mapOpenLibraryDocument({ ...DOCUMENT, isbn: ['9780000000000', '0307346609'] }).metadata.isbn, '0307346609');
});

test('search passes the queried ISBN through to mapping', async () => {
  const plugin = createOpenLibraryPlugin({
    fetch: async () => ({ ok: true, json: async () => ({ docs: [{ ...DOCUMENT, isbn: ['9780307351937', '0307346609'] }] }) }),
  });
  const [result] = await plugin.search({ isbn: '0307346609' });
  assert.equal(result.metadata.isbn, '0307346609');
});

test('maps MARC language codes to ISO 639-1', () => {
  assert.equal(mapOpenLibraryDocument(DOCUMENT).metadata.language, 'en');
  for (const [marc, iso] of [['fre', 'fr'], ['fra', 'fr'], ['ger', 'de'], ['spa', 'es'], ['por', 'pt'], ['ita', 'it'], ['jpn', 'ja'], ['chi', 'zh'], ['rus', 'ru'], ['dut', 'nl']]) {
    assert.equal(mapOpenLibraryDocument({ ...DOCUMENT, language: [marc] }).metadata.language, iso);
  }
});

const edition = (title, publisher, isbn, language, over = {}) => ({
  key: `/books/${isbn}`, title, publishers: [publisher], isbn_13: [isbn], languages: language ? [{ key: `/languages/${language}` }] : undefined, ...over,
});
const EDITIONS = [
  edition('Neuromante', 'Norma', '9788445070840', 'spa', { covers: [1] }),
  edition('Neuromancer', 'Books On Tape', '9780736638364', 'eng', { physical_format: 'Audio cassette' }),
  edition('Neuromancer', 'Thorndike Large Print', '9780441569595', 'eng', { covers: [3] }),
  edition('Neuromancer', 'Ace', '9780441569564', 'eng', { covers: [2] }),
];

test('pickEdition replaces an audiobook ISBN with a text edition in the same language', () => {
  assert.equal(pickEdition(EDITIONS, { title: 'Neuromancer', isbn: '9780736638364', language: 'nl' }).publishers[0], 'Ace');
  assert.equal(pickEdition(EDITIONS, { title: 'Neuromancer' }).publishers[0], 'Ace');
  assert.equal(pickEdition(EDITIONS, { title: 'Neuromancer', language: 'es' }).publishers[0], 'Norma');
  assert.equal(pickEdition(EDITIONS, { isbn: '9788445070840', language: 'en' }).publishers[0], 'Norma');
  assert.equal(pickEdition(EDITIONS, { title: 'Neuromancer', language: 'ja' }), null);
});

test('search takes publisher, language and ISBN from one edition, never from the work lists', async () => {
  const work = { ...DOCUMENT, title: 'Neuromancer', publisher: ['Norma', 'Ace'], language: ['spa', 'eng'], isbn: ['9788445070840', '9780736638364'] };
  const search = async ok => (await createOpenLibraryPlugin({ fetch: async url => ({
    ok: String(url).includes('search.json') || ok,
    json: async () => (String(url).includes('editions.json') ? { entries: EDITIONS }
      : String(url).includes('search.json') ? { docs: [work] }
        : { description: { value: 'A washed-up hacker is hired for one last job in cyberspace. ([source][1])\n\n----------\nAlso in: Omnibus' } }),
  }) }).search({ title: 'Neuromancer', isbn: '9780736638364' }))[0];

  const found = await search(true);
  assert.deepEqual([found.metadata.publisher, found.metadata.language, found.metadata.isbn], ['Ace', 'en', '9780441569564']);
  assert.equal(found.metadata.description, 'A washed-up hacker is hired for one last job in cyberspace.');
  assert.equal(found.sameWorkIsbn, '9780736638364');
  // Without the edition list, unknown is better than somebody else's edition.
  const bare = await search(false);
  assert.deepEqual([bare.metadata.publisher, bare.metadata.language], ['', '']);
});

test('cleanDescription drops stubs', () => {
  assert.equal(cleanDescription('Fantasy novel.'), '');
  assert.equal(cleanDescription(undefined), '');
});

test('an ISBN filed under the wrong author falls back to title and author', async () => {
  const asked = [];
  const plugin = createOpenLibraryPlugin({ fetch: async url => {
    asked.push(url);
    if (!url.pathname.endsWith('search.json')) return { ok: true, json: async () => ({}) };
    const docs = url.searchParams.has('isbn')
      ? [{ key: '/works/OL1W', title: 'Forever War', author_name: ['Robert Graham'], isbn: ['9780575111448'] }]
      : [{ key: '/works/OL2W', title: 'The Forever War', author_name: ['Joe Haldeman'] }, { key: '/works/OL3W', title: 'The Forever War Companion', author_name: ['Joe Haldeman'] }];
    return { ok: true, json: async () => ({ docs }) };
  } });
  const found = await plugin.search({ title: 'The Forever War', authors: ['Haldeman, Joe'], isbn: '9780575111448' });
  assert.deepEqual(found.map(record => [record.id, record.sameWorkIsbn]), [['/works/OL2W', '9780575111448']]);
});
