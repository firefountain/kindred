import assert from 'node:assert/strict';
import test from 'node:test';
import { readEpub } from '../../epub-core/src/index.js';
import { createPublicationsProvider, parseFeed, extractArticle } from '../src/index.js';

const FEED = `<?xml version="1.0"?><rss><channel>
<item><title>Story one</title><link>https://news.test/a</link><pubDate>Sat, 12 Dec 2026 10:00:00 GMT</pubDate><description>One line</description></item>
<item><title>Story two</title><link>https://news.test/b</link><description>Another line</description></item>
</channel></rss>`;

const ARTICLE = `<html><body><article id="story"><h1>Head</h1>${'<p>Body paragraph.</p>'.repeat(40)}<img src="/pix.jpg"/></article><script>x()</script></body></html>`;

function response(body, type = 'text/html') {
  return {
    ok: true,
    status: 200,
    headers: { get: () => type },
    async text() { return body; },
    async arrayBuffer() { return new TextEncoder().encode(body).buffer; },
  };
}

test('parses RSS items', () => {
  const items = parseFeed(FEED, 'https://news.test');
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Story one');
  assert.equal(items[0].link, 'https://news.test/a');
});

test('extracts the article body and drops scripts', () => {
  const body = extractArticle(ARTICLE, 'https://news.test/a');
  assert.match(body, /Body paragraph/);
  assert.doesNotMatch(body, /x\(\)/);
});

test('builds a valid EPUB edition', async () => {
  const provider = createPublicationsProvider({
    publications: [{ id: 'p1', name: 'Paper', feed: 'https://news.test/rss', site: 'https://news.test', language: 'pt-PT' }],
    fetchImpl: async url => {
      const href = String(url);
      if (href.endsWith('/rss')) return response(FEED, 'application/rss+xml');
      if (href.endsWith('.jpg')) return response('img', 'image/jpeg');
      return response(ARTICLE);
    },
  });

  const edition = await provider.build('p1', { limit: 2 });
  assert.equal(edition.count, 2);
  assert.match(edition.fileName, /\.epub$/);

  const parsed = readEpub(edition.buffer);
  assert.equal(parsed.validation.valid, true);
  assert.match(parsed.metadata.title, /Paper/);
});


test('builds a print edition PDF from page images', async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x10, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);
  const provider = createPublicationsProvider({
    printEditions: [{ id: 'p1', name: 'Paper', cid: '2161', language: 'pt-PT' }],
    fetchImpl: async url => {
      const parsed = new URL(String(url));
      const page = Number(parsed.searchParams.get('page'));
      if (page > 2) return { ok: false, status: 404, headers: { get: () => null }, async arrayBuffer() { return new ArrayBuffer(0); } };
      const copy = new Uint8Array(jpeg);
      return { ok: true, status: 200, headers: { get: () => 'image/jpeg' }, async arrayBuffer() { return copy.buffer; } };
    },
  });

  const edition = await provider.buildPrint('p1', { date: '2026-12-12' });
  assert.equal(edition.count, 2);
  assert.equal(edition.format, 'PDF');
  assert.match(edition.fileName, /\.pdf$/);
  assert.equal(edition.buffer.subarray(0, 5).toString(), '%PDF-');
});
