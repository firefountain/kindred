import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLocSearchUrl,
  createLibraryOfCongressPlugin,
  mapLocResult,
} from '../src/index.js';

const RESULT = {
  id: 'http://www.loc.gov/item/123/',
  title: 'World War Z',
  contributor: ['Max Brooks'],
  publisher: ['Crown'],
  language: ['english'],
  description: ['<p>An oral history.</p>'],
  number: ['isbn 9780307351937', 'lccn 2006xxxxx'],
  subject: ['zombies', 'horror'],
  image_url: ['https://tile.loc.gov/cover.jpg'],
};

test('builds an ISBN-or-title query', () => {
  const withIsbn = buildLocSearchUrl({ isbn: '978-0-307-35193-7', title: 'Ignored' });
  assert.equal(withIsbn.searchParams.get('fo'), 'json');
  assert.equal(withIsbn.searchParams.get('q'), '9780307351937');

  const withTitle = buildLocSearchUrl({ title: 'World War Z', authors: ['Max Brooks'] });
  assert.equal(withTitle.searchParams.get('q'), 'World War Z Max Brooks');
});

test('maps a result, extracts the ISBN and strips markup', () => {
  const result = mapLocResult(RESULT);
  assert.equal(result.providerId, 'libraryOfCongress');
  assert.equal(result.metadata.title, 'World War Z');
  assert.deepEqual(result.metadata.authors, ['Max Brooks']);
  assert.equal(result.metadata.publisher, 'Crown');
  assert.equal(result.metadata.isbn, '9780307351937');
  assert.equal(result.metadata.description, 'An oral history.');
  assert.deepEqual(result.metadata.tags, ['zombies', 'horror']);
  assert.equal(result.metadata.cover.url, 'https://tile.loc.gov/cover.jpg');
});

test('search filters titleless results and exposes plugin identity', async () => {
  const plugin = createLibraryOfCongressPlugin({
    fetch: async () => ({ ok: true, json: async () => ({ results: [RESULT, { id: 'y' }] }) }),
  });
  const results = await plugin.search({ title: 'World War Z' });
  assert.equal(results.length, 1);
  assert.equal(plugin.id, 'libraryOfCongress');
  assert.equal(plugin.priority, 600);
});

test('extractIsbn takes the leading ISBN token and ignores qualifiers', async () => {
  const { extractIsbn } = await import('../src/index.js');
  assert.equal(extractIsbn(['isbn 0306406152 (v. 2)']), '0306406152');
  assert.equal(extractIsbn(['ISBN: 978-0-306-40615-7 (pbk.)']), '9780306406157');
  assert.equal(extractIsbn(['lccn 2006012345', 'isbn 0306406153 (bad check)', 'isbn 9780307351937']), '9780307351937');
  assert.equal(extractIsbn([], ['0306406152 (v. 2)']), '0306406152');
  assert.equal(extractIsbn(['lccn 0306406152']), '');
  assert.equal(mapLocResult({ ...RESULT, number: ['isbn 0306406152 (v. 2)'] }).metadata.isbn, '0306406152');
});
