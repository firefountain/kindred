import assert from 'node:assert/strict';
import test from 'node:test';
import { createStoryGraphProvider, toMetadataCandidate, cleanCookie, isChallenge } from '../src/index.js';
import { parseBookHtml, parseSearchHtml } from '../src/parse.js';

const BOOK = `<html><head>
<script type="application/ld+json">${JSON.stringify({
  '@type': 'Book', name: 'Dune', author: [{ name: 'Frank Herbert' }],
  description: 'A desert planet.', image: 'https://cdn.test/dune.jpg',
  aggregateRating: { ratingValue: 4.27 }, isbn: '9780307351937', numberOfPages: 412,
})}</script></head><body>
<a href="/genres/science-fiction">Science fiction</a>
<a href="/moods/tense">Tense</a>
</body></html>`;

const SEARCH = `<html><body>
<a href="/books/0385c0cd-3efa-4037-8635-a9f4a4386942">Dune</a>
<a href="/books/1111c0cd-3efa-4037-8635-a9f4a4386942">Children of Dune</a>
<a href="/books/0385c0cd-3efa-4037-8635-a9f4a4386942">Dune duplicate</a>
</body></html>`;

test('cleans pasted cookie strings', () => {
  assert.equal(cleanCookie('Cookie: a=1;\n b=2'), 'a=1; b=2');
});

test('detects a Cloudflare challenge', () => {
  assert.equal(isChallenge('<title>Just a moment...</title>'), true);
  assert.equal(isChallenge('<title>Just a moment</title><a href="/books/x">'), false);
});

test('parses JSON-LD book metadata', () => {
  const book = parseBookHtml(BOOK);
  assert.equal(book.title, 'Dune');
  assert.deepEqual(book.authors, ['Frank Herbert']);
  assert.equal(book.rating, 4.27);
  assert.deepEqual(book.tags, ['Science fiction', 'Tense']);
});

test('parses and dedupes search results', () => {
  const results = parseSearchHtml(SEARCH);
  assert.equal(results.length, 2);
  assert.equal(results[0].id, '0385c0cd-3efa-4037-8635-a9f4a4386942');
});

test('sends cookies and maps a lookup to a metadata candidate', async () => {
  let sentCookie = '';
  const provider = createStoryGraphProvider({
    cookies: 'Cookie: cf_clearance=abc; session=def',
    fetchImpl: async (url, init) => {
      sentCookie = init.headers.Cookie;
      const body = String(url).includes('/browse') ? SEARCH : BOOK;
      return { ok: true, status: 200, async text() { return body; } };
    },
  });
  const found = await provider.lookup('dune');
  assert.match(sentCookie, /cf_clearance=abc/);
  const candidate = toMetadataCandidate(found);
  assert.equal(candidate.source, 'StoryGraph');
  assert.equal(candidate.coverUrl, 'https://cdn.test/dune.jpg');
});

test('raises on a challenge page', async () => {
  const provider = createStoryGraphProvider({
    cookies: 'cf_clearance=old',
    fetchImpl: async () => ({ ok: false, status: 403, async text() { return '<title>Just a moment...</title>'; } }),
  });
  await assert.rejects(() => provider.search('dune'), /fresh cookies/);
});
