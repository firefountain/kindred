import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAnnasProvider } from '../src/index.js';
import { createDomainResolver, isParked, looksLikeAnnas } from '../src/domains.js';
import { parseAnnasResults, parseLibgenResults, parsePartnerLinks } from '../src/parse.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const searchHtml = fs.readFileSync(path.join(FIXTURES, 'search.html'), 'utf8');
const libgenHtml = fs.readFileSync(path.join(FIXTURES, 'libgen.html'), 'utf8');

function response(status, body, headers = {}) {
  const map = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), String(value)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: key => map.get(String(key).toLowerCase()) ?? null,
      getSetCookie: () => (map.has('set-cookie') ? [map.get('set-cookie')] : []),
    },
    async text() { return typeof body === 'string' ? body : JSON.stringify(body); },
    async arrayBuffer() {
      if (Buffer.isBuffer(body)) {
        const copy = new Uint8Array(body.byteLength);
        copy.set(body);
        return copy.buffer;
      }
      return new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body)).buffer;
    },
  };
}

function makeProvider({ dir, key = 'secret', fetchImpl }) {
  return createAnnasProvider({
    dataDir: dir,
    key,
    fetchImpl,
    resolver: createDomainResolver({ candidates: ['aa.test'], fetchImpl }),
  });
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'annas-test-'));
}

function bytes(md5) {
  return Buffer.from(`book-${md5}${'x'.repeat(2048)}`);
}

test('parses Anna\'s result rows and dedupes md5 anchors', () => {
  const results = parseAnnasResults(searchHtml, 'https://aa.test');
  assert.equal(results.length, 2);
  assert.equal(results[0].title, 'Dune');
  assert.deepEqual(results[0].authors, ['Frank Herbert', 'Brian Herbert']);
  assert.equal(results[0].size, Math.round(2.4 * 1024 ** 2));
  assert.equal(results[0].coverUrl, 'https://aa.test/covers/1111.jpg');
  assert.equal(results[0].format, 'epub');
});

test('parses LibGen rows', () => {
  const results = parseLibgenResults(libgenHtml, 'https://libgen.li');
  assert.equal(results.length, 2);
  assert.equal(results[0].md5, '33333333333333333333333333333333');
  assert.equal(results[0].title, 'Trapped in Wonderland');
  assert.deepEqual(results[0].authors, ['Dani Hoots']);
  assert.equal(results[0].format, 'epub');
  assert.equal(results[1].format, 'pdf');
});

test('parses partner links but skips archive navigation', () => {
  const html = '<a href="/search?q=x">s</a><a href="https://cdn.example/file.epub">dl</a>';
  assert.deepEqual(parsePartnerLinks(html, 'https://aa.test'), ['https://cdn.example/file.epub']);
});

test('detects parked domains and archive titles', () => {
  assert.equal(looksLikeAnnas('Anna’s Archive: LibGen'), true);
  assert.equal(isParked('This domain is for sale!'), true);
  assert.equal(isParked('Anna’s Archive'), false);
});

test('resolver skips parked and dead domains', async () => {
  const resolver = createDomainResolver({
    candidates: ['parked.test', 'dead.test', 'live.test'],
    fetchImpl: async url => {
      const host = new URL(String(url)).hostname;
      if (host === 'parked.test') return response(200, '<title>Domain for sale</title>');
      if (host === 'dead.test') throw new Error('offline');
      return response(200, '<title>Anna’s Archive</title>');
    },
  });
  assert.equal(await resolver.get(), 'https://live.test');
});

function providerFetch(routes) {
  return async (url, init = {}) => {
    const parsed = new URL(String(url));
    const method = init.method || 'GET';
    const key = `${method} ${parsed.hostname}${parsed.pathname}`;
    let handler = routes[key];
    if (!handler) {
      let bestLength = -1;
      for (const [pattern, candidate] of Object.entries(routes)) {
        const [patternMethod, target] = pattern.split(' ');
        if (patternMethod !== method) continue;
        const slash = target.indexOf('/');
        const hostname = target.slice(0, slash);
        const prefix = target.slice(slash);
        if (hostname === parsed.hostname && parsed.pathname.startsWith(prefix) && prefix.length > bestLength) {
          handler = candidate;
          bestLength = prefix.length;
        }
      }
    }
    if (!handler) return response(404, 'not found');
    return handler(parsed, init);
  };
}

test('login posts the key and search uses the session', async () => {
  const dir = tempDir();
  let loginBody = '';
  const fetchImpl = providerFetch({
    'GET aa.test/': () => response(200, '<title>Anna’s Archive</title>'),
    'POST aa.test/account/': (url, init) => {
      loginBody = String(init.body);
      return response(200, 'ok', { 'set-cookie': '__ddg1_=abc; Path=/' });
    },
    'GET aa.test/search': () => response(200, searchHtml),
  });
  const storage = path.join(dir, 'annas-cookies.json');
  const provider = makeProvider({ dir, fetchImpl });
  fs.mkdirSync(dir, { recursive: true });
  await provider.login();
  assert.match(loginBody, /key=secret/);

  const jarText = fs.readFileSync(storage, 'utf8');
  assert.match(jarText, /__ddg1_/);

  const result = await provider.search('dune');
  assert.equal(result.source, 'annas-archive');
  assert.equal(result.results.length, 2);
});

test('search relogins on challenge then falls back to LibGen', async () => {
  const dir = tempDir();
  let logins = 0;
  let searches = 0;
  const fetchImpl = providerFetch({
    'GET aa.test/': () => response(200, '<title>Anna’s Archive</title>'),
    'POST aa.test/account/': () => { logins += 1; return response(200, 'ok'); },
    'GET aa.test/search': () => { searches += 1; return response(403, '<title>DDoS-Guard</title>'); },
    'GET libgen.li/index.php': () => response(200, libgenHtml),
  });
  const provider = makeProvider({ dir, fetchImpl });
  fs.mkdirSync(dir, { recursive: true });
  const result = await provider.search('dune');
  assert.equal(result.source, 'libgen');
  assert.ok(result.results.every(item => item.format === 'epub'));
  assert.ok(searches >= 2);
  assert.ok(logins >= 2);
});

test('fast download verifies md5 and returns bytes', async () => {
  const dir = tempDir();
  const buffer = bytes('fast');
  const md5 = crypto.createHash('md5').update(buffer).digest('hex');
  const fetchImpl = providerFetch({
    'GET aa.test/': () => response(200, '<title>Anna’s Archive</title>'),
    'GET aa.test/dyn/api/fast_download.json': () => response(200, { download_url: 'https://cdn.test/file.epub', account_fast_download_info: { fast_downloads_left: 20 } }),
    'GET cdn.test/file.epub': () => response(200, buffer, { 'content-disposition': 'attachment; filename="Dune.epub"' }),
  });
  const provider = makeProvider({ dir, fetchImpl });
  fs.mkdirSync(dir, { recursive: true });
  const result = await provider.download(md5, { title: 'Dune' });
  assert.equal(result.via, 'fast');
  assert.equal(result.filename, 'Dune.epub');
  assert.equal(crypto.createHash('sha256').update(result.buffer).digest('hex'), result.sha256);
});

test('download rejects an md5 mismatch', async () => {
  const dir = tempDir();
  const fetchImpl = providerFetch({
    'GET aa.test/': () => response(200, '<title>Anna’s Archive</title>'),
    'GET aa.test/dyn/api/fast_download.json': () => response(200, { download_url: 'https://cdn.test/file.epub' }),
    'GET cdn.test/file.epub': () => response(200, Buffer.from('different bytes')),
  });
  const provider = makeProvider({ dir, fetchImpl });
  fs.mkdirSync(dir, { recursive: true });
  await assert.rejects(() => provider.download('11111111111111111111111111111111'), /md5 mismatch/);
});

test('download falls back to the slow page when fast is unauthorized', async () => {
  const dir = tempDir();
  const buffer = bytes('slow');
  const md5 = crypto.createHash('md5').update(buffer).digest('hex');
  const fetchImpl = providerFetch({
    'GET aa.test/': () => response(200, '<title>Anna’s Archive</title>'),
    'GET aa.test/dyn/api/fast_download.json': () => response(401, { error: 'invalid key' }),
    'GET aa.test/slow_download': () => response(200, '<a href="https://cdn.test/file.epub">download</a>'),
    'GET cdn.test/file.epub': () => response(200, buffer),
  });
  const provider = makeProvider({ dir, fetchImpl });
  fs.mkdirSync(dir, { recursive: true });
  const result = await provider.download(md5);
  assert.equal(result.via, 'slow');
});

test('follows a POST 302 as GET without its body', async () => {
  const dir = tempDir();
  const seen = [];
  const fetchImpl = providerFetch({
    'GET aa.test/': () => response(200, '<title>Anna’s Archive</title>'),
    'POST aa.test/account/': () => response(302, '', { location: '/account/' }),
    'GET aa.test/account/': (url, init) => { seen.push({ method: init.method, body: init.body }); return response(200, 'ok'); },
  });
  const provider = makeProvider({ dir, fetchImpl });
  fs.mkdirSync(dir, { recursive: true });
  await provider.login();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, 'GET');
  assert.equal(seen[0].body, undefined);
});

test('size and year come from the visible line, not from ids, scripts or titles', () => {
  const row = line => `<a href="/md5/cce57196c2cafde533996fdb93aab2b6">1984</a><script>var x = "2MB";</script><div>${line}</div>`;
  const parse = line => parseAnnasResults(row(line), 'https://aa.test')[0];
  assert.deepEqual([parse('English [en] · EPUB · 0.5MB · 2015 · Book').size, parse('English [en] · EPUB · 0.5MB · 2015 · Book').year], [524288, 2015]);
  assert.deepEqual([parse('English [en] · EPUB · 0.5MB · Book').size, parse('English [en] · EPUB · 0.5MB · Book').year], [524288, null]);
  assert.equal(parse('').size, null);
});

test('author names keep their commas and lose dates and repeats', () => {
  const authors = text => parseAnnasResults(`<a href="/md5/${'a'.repeat(32)}">Title</a><a href="/search?q=x"><span class="icon-[mdi--user-edit]"></span> ${text}</a>`, 'https://aa.test')[0].authors;
  assert.deepEqual(authors('Wells, H. G. (Herbert George), 1866-1946; Mac Adam, Alfred J.'), ['Wells, H. G.', 'Mac Adam, Alfred J.']);
  assert.deepEqual(authors('H. G. Wells [Wells, H. G.]'), ['H. G. Wells']);
  assert.deepEqual(authors('Garth Ennis, Jacen Burrows (artist, cover), Juanmar (colorist)'), ['Garth Ennis', 'Jacen Burrows', 'Juanmar']);
  assert.deepEqual(authors('Le Guin, Ursula K.'), ['Le Guin, Ursula K.']);
  assert.deepEqual(parseAnnasResults(`<a href="/md5/${'b'.repeat(32)}">Title</a>`, 'https://aa.test')[0].authors, []);
});

test('search asks for the chosen kind, and a comic keeps its own extension', async () => {
  const dir = tempDir();
  const buffer = bytes('comic');
  const md5 = crypto.createHash('md5').update(buffer).digest('hex');
  const asked = [];
  const row = (id, title, format) => `<a href="/md5/${id}">${title}</a><div>${format} · 2.0MB · 1911</div>`;
  const html = row(md5, 'Little Nemo 1911.cbr', 'CBR') + row('2'.repeat(32), 'Little Nemo', 'EPUB') + row('3'.repeat(32), 'Nemo', 'PDF');
  const provider = makeProvider({ dir, fetchImpl: providerFetch({
    'GET aa.test/': () => response(200, '<title>Anna’s Archive</title>'),
    'POST aa.test/account/': () => response(200, 'ok'),
    'GET aa.test/search': url => { asked.push(new URL(String(url)).searchParams.getAll('ext')); return response(200, html); },
    'GET aa.test/dyn/api/fast_download.json': () => response(200, { download_url: 'https://cdn.test/file' }),
    'GET cdn.test/file': () => response(200, buffer),
  }) });
  const formats = async kind => (await provider.search('nemo', { kind })).results.map(result => result.format);
  assert.deepEqual([await formats('all'), await formats('books'), await formats('comics')], [['cbr', 'epub'], ['epub'], ['cbr']]);
  assert.deepEqual(asked, [['epub', 'cbr', 'cbz'], ['epub'], ['cbr', 'cbz']]);
  assert.equal((await provider.download(md5)).filename, 'Little Nemo 1911.cbr');
  await assert.rejects(() => provider.download(md5, { size: 2 ** 31 }), /over 1 GB/);
});
