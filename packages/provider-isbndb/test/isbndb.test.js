import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildIsbndbSearchUrl,
  createIsbndbPlugin,
  mapIsbndbBook,
} from '../src/index.js';

const BOOK = {
  title: 'World War Z',
  title_long: 'World War Z: An Oral History of the Zombie War',
  authors: ['Max Brooks'],
  publisher: 'Crown',
  language: 'en',
  synopsis: '<b>An oral history.</b>',
  isbn13: '9780307351937',
  isbn: '0307346609',
  subjects: ['Zombies', 'Horror'],
  image: 'https://images.isbndb.com/cover.jpg',
};

test('builds /book/:isbn for ISBN lookups and /books/:title otherwise', () => {
  assert.equal(buildIsbndbSearchUrl({ isbn: '978-0-307-35193-7' }).pathname, '/book/9780307351937');
  const byTitle = buildIsbndbSearchUrl({ title: 'World War Z' });
  assert.equal(byTitle.pathname, '/books/World%20War%20Z');
  assert.equal(byTitle.searchParams.get('column'), 'title');
});

test('maps a book record', () => {
  const result = mapIsbndbBook(BOOK);
  assert.equal(result.providerId, 'isbnDb');
  assert.equal(result.metadata.title, 'World War Z');
  assert.equal(result.metadata.subtitle, 'World War Z: An Oral History of the Zombie War');
  assert.equal(result.metadata.isbn, '9780307351937');
  assert.equal(result.metadata.description, 'An oral history.');
  assert.deepEqual(result.metadata.tags, ['Zombies', 'Horror']);
  assert.equal(result.metadata.cover.url, 'https://images.isbndb.com/cover.jpg');
});

test('is inert without an API key, active with one', async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ book: BOOK }) });
  const noKey = createIsbndbPlugin({ fetch: fetchImpl });
  assert.deepEqual(await noKey.search({ isbn: '9780307351937' }), []);

  const withKey = createIsbndbPlugin({ fetch: fetchImpl, apiKey: 'test-key' });
  const results = await withKey.search({ isbn: '9780307351937' });
  assert.equal(results.length, 1);
  assert.equal(results[0].metadata.title, 'World War Z');
  assert.equal(withKey.priority, 620);
});

test('sends the Authorization header when keyed', async () => {
  let seen = null;
  const plugin = createIsbndbPlugin({
    apiKey: 'secret',
    fetch: async (_url, init) => { seen = init; return { ok: true, json: async () => ({ books: [BOOK] }) }; },
  });
  await plugin.search({ title: 'World War Z' });
  assert.equal(seen.headers.Authorization, 'secret');
});

test('does not call /books/ when there is no ISBN and no title', async () => {
  let calls = 0;
  const plugin = createIsbndbPlugin({
    apiKey: 'k',
    fetch: async () => { calls += 1; return { ok: true, json: async () => ({ books: [BOOK] }) }; },
  });
  assert.equal(buildIsbndbSearchUrl({}), null);
  assert.deepEqual(await plugin.search({ authors: ['Max Brooks'] }), []);
  assert.deepEqual(await plugin.search({ title: '   ' }), []);
  assert.equal(calls, 0);
});

test('treats a 404 as an empty result rather than an error', async () => {
  const plugin = createIsbndbPlugin({
    apiKey: 'k',
    fetch: async () => ({ ok: false, status: 404, json: async () => ({ errorMessage: 'Not Found' }) }),
  });
  assert.deepEqual(await plugin.search({ isbn: '9780307351937' }), []);

  const failing = createIsbndbPlugin({
    apiKey: 'k',
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
  });
  await assert.rejects(() => failing.search({ isbn: '9780307351937' }), /status 500/);
});
