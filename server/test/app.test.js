import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import AdmZip from 'adm-zip';
import { createApp } from '../src/index.js';
import { securityConfig } from '../src/security.js';

const LIB = 'lib_test';

function seed(dataDir, items, kind = 'kindle-mtp') {
  fs.writeFileSync(path.join(dataDir, 'kindred-state.json'), JSON.stringify({
    version: 1,
    activeLibraryId: LIB,
    libraries: { [LIB]: { id: LIB, name: 'Test', kind, items } },
    jobs: {},
  }));
}

async function start({ env = {}, kindle = {}, enrichment = {}, items, kind } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-app-'));
  seed(dataDir, items || [{ id: 'item1', type: 'book', title: 'Old', authors: ['A'], metadataSource: {} }], kind);
  const created = createApp({ dataDir, kindle, enrichment, security: securityConfig(env) });
  const server = await new Promise(resolve => { const s = created.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (route, init = {}) => fetch(`${base}${route}`, init);
  return { ...created, server, call, close: () => new Promise(resolve => server.close(resolve)) };
}

const json = body => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('rejects state-changing requests from foreign origins but allows the web app and origin-less clients', async () => {
  const ctx = await start();
  try {
    const foreign = await ctx.call(`/api/v1/libraries/${LIB}/open`, { method: 'POST', headers: { origin: 'https://evil.example' } });
    assert.equal(foreign.status, 403);
    const form = new FormData();
    form.append('books', new Blob(['x']), 'a.epub');
    const foreignUpload = await ctx.call(`/api/v1/libraries/${LIB}/books`, { method: 'POST', body: form, headers: { origin: 'https://evil.example' } });
    assert.equal(foreignUpload.status, 403);
    const webApp = await ctx.call(`/api/v1/libraries/${LIB}/open`, { method: 'POST', headers: { origin: 'http://localhost:4310' } });
    assert.equal(webApp.status, 200);
    const curl = await ctx.call(`/api/v1/libraries/${LIB}/open`, { method: 'POST' });
    assert.equal(curl.status, 200);
    const read = await ctx.call('/api/v1/health', { headers: { origin: 'https://evil.example' } });
    assert.equal(read.status, 200);
    assert.equal(read.headers.get('access-control-allow-origin'), null);
    const allowed = await ctx.call('/api/v1/health', { headers: { origin: 'http://127.0.0.1:4310' } });
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4310');
    // fetch() will not let us forge Host; use a raw request (DNS rebinding).
    const status = host => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: ctx.server.address().port, path: '/api/v1/health', headers: { host } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    assert.equal(await status('attacker.example:4311'), 403);
    assert.equal(await status('localhost:4310'), 200);
  } finally { await ctx.close(); }
});

test('KINDRED_API_TOKEN requires a bearer token on /api routes', async () => {
  const ctx = await start({ env: { KINDRED_API_TOKEN: 's3cret' } });
  try {
    assert.equal((await ctx.call('/api/v1/health')).status, 401);
    assert.equal((await ctx.call('/api/v1/health', { headers: { authorization: 'Bearer wrong' } })).status, 401);
    assert.equal((await ctx.call('/api/v1/health', { headers: { authorization: 'Bearer s3cret' } })).status, 200);
  } finally { await ctx.close(); }
});

test('security config defaults to loopback and the web app origins', () => {
  const config = securityConfig({});
  assert.equal(config.host, '127.0.0.1');
  assert.deepEqual([...config.allowedOrigins], ['http://localhost:4310', 'http://127.0.0.1:4310']);
  assert.deepEqual([...securityConfig({ KINDRED_ALLOWED_ORIGINS: 'http://a:1, http://b:2/' }).allowedOrigins], ['http://a:1', 'http://b:2']);
});

test('prototype-polluting library ids are rejected', async () => {
  const ctx = await start();
  try {
    for (const id of ['__proto__', 'constructor']) {
      const res = await ctx.call(`/api/v1/libraries/${id}/open`, { method: 'POST' });
      assert.ok([400, 404].includes(res.status), `${id} -> ${res.status}`);
      const rename = await ctx.call(`/api/v1/libraries/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x' }) });
      assert.ok([400, 404].includes(rename.status));
    }
    assert.equal({}.name, undefined);
    assert.equal({}.lastOpenedAt, undefined);
  } finally { await ctx.close(); }
});

test('PUT item returns 200 with sync.written=false when the Kindle has nothing to change', async () => {
  let calls = 0;
  const ctx = await start({ kindle: { syncCalibreMetadataToKindle: async ({ dryRun }) => { calls += 1; assert.equal(dryRun, false); return { dryRun: false, changedEntries: 0, skippedEntries: 0 }; } } });
  try {
    const res = await ctx.call(`/api/v1/libraries/${LIB}/items/item1`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'New' }) });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.item.title, 'New');
    assert.equal(body.sync.written, false);
    assert.match(body.sync.reason, /Nothing was written/);
    assert.equal(calls, 1, 'preview and write share one device call / lock slot');
  } finally { await ctx.close(); }
});

test('upload: invalid metadata is a 400 and an all-failed upload is a 422 with an error string', async () => {
  const ctx = await start({ kindle: { uploadBookToKindle: async () => { throw new Error('Kindle unplugged'); } } });
  const form = metadata => {
    const data = new FormData();
    data.append('books', new Blob(['not really a mobi']), 'book.mobi');
    if (metadata !== undefined) data.append('metadata', metadata);
    return data;
  };
  try {
    for (const bad of ['{"fileName":"book.mobi"}', '[null]', '"x"']) {
      const res = await ctx.call(`/api/v1/libraries/${LIB}/books`, { method: 'POST', body: form(bad) });
      assert.equal(res.status, 400, bad);
      assert.ok((await res.json()).error);
    }
    const res = await ctx.call(`/api/v1/libraries/${LIB}/books`, { method: 'POST', body: form('[]') });
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.match(body.error, /Kindle unplugged/);
    assert.deepEqual(body.added, []);
    assert.equal(body.errors.length, 1);
    // Multer temp files are removed once the request is over.
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(fs.readdirSync(path.join(os.tmpdir(), 'kindred-uploads')).filter(name => {
      const stat = fs.statSync(path.join(os.tmpdir(), 'kindred-uploads', name));
      return Date.now() - stat.mtimeMs < 5_000;
    }), []);
  } finally { await ctx.close(); }
});

test('upload applies reviewed metadata to the sanitised filename the Kindle stores', async () => {
  const ctx = await start({
    kindle: {
      uploadBookToKindle: async ({ filename }) => ({ verified: true, handle: 7, filename: filename.replace(/:/g, '_') }),
      scanKindleMtp: async () => ({
        device: { name: 'Kindle', serialNumber: 'S1' },
        items: [{ id: 'scanned', type: 'book', title: 'Dune_ Messiah', fileName: 'Dune_ Messiah.mobi', authors: [] }],
      }),
    },
  });
  try {
    const data = new FormData();
    data.append('books', new Blob(['mobi bytes']), 'Dune: Messiah.mobi');
    data.append('metadata', JSON.stringify([{ fileName: 'Dune: Messiah.mobi', title: 'Dune Messiah', authors: ['Frank Herbert'] }]));
    const res = await ctx.call(`/api/v1/libraries/${LIB}/books`, { method: 'POST', body: data });
    assert.equal(res.status, 201);
    const body = await res.json();
    const item = body.library.items.find(value => value.id === 'scanned');
    assert.equal(item.title, 'Dune Messiah');
    assert.deepEqual(item.authors, ['Frank Herbert']);
  } finally { await ctx.close(); }
});

test('enrichment does not overwrite fields edited while it was running', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const ctx = await start({
    items: [{ id: 'item1', type: 'book', title: 'Old', authors: [], publisher: '', metadataSource: {} }],
    enrichment: {
      enrichLibraryItem: async item => {
        await gate;
        return { ...item, authors: ['Provider Author'], publisher: 'Provider Pub', metadataSource: { authors: 'Open Library', publisher: 'Open Library' }, metadataMatch: { bestScore: 90 } };
      },
    },
  });
  try {
    const pending = ctx.call(`/api/v1/libraries/${LIB}/items/item1/enrich`, { method: 'POST' });
    await new Promise(resolve => setTimeout(resolve, 50));
    ctx.store.updateItem(LIB, 'item1', { publisher: 'User Pub', title: 'User Title' });
    release();
    const body = await (await pending).json();
    assert.equal(body.item.publisher, 'User Pub');
    assert.equal(body.item.title, 'User Title');
    assert.deepEqual(body.item.authors, ['Provider Author']);
    assert.equal(body.item.metadataSource.authors, 'Open Library');
    assert.equal(body.item.metadataSource.publisher, 'Kindred edit');
  } finally { await ctx.close(); }
});


function epubBytes() {
  const zip = new AdmZip();
  zip.addFile('mimetype', Buffer.from('application/epub+zip'));
  zip.addFile('META-INF/container.xml', Buffer.from(`<?xml version="1.0"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`));
  zip.addFile('OEBPS/ch.xhtml', Buffer.from('<html xmlns="http://www.w3.org/1999/xhtml"><body>Hi</body></html>'));
  zip.addFile('OEBPS/content.opf', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="id" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">9780307351937</dc:identifier><dc:title>Local Add</dc:title><dc:language>en</dc:language></metadata>
  <manifest><item id="ch" href="ch.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="ch"/></spine>
</package>`));
  return zip.toBuffer();
}

test('adds uploaded books to a local shelf without touching the Kindle', async () => {
  const ctx = await start({ kind: 'local', enrichment: { enrichLibraryItem: async item => item } });
  try {
    const form = new FormData();
    form.append('books', new Blob([epubBytes()]), 'local.epub');
    const response = await ctx.call(`/api/v1/libraries/${LIB}/books/local`, { method: 'POST', body: form });
    const payload = await response.json();
    assert.equal(response.status, 201);
    assert.equal(payload.added.length, 1);
    assert.equal(payload.added[0].title, 'Local Add');
    assert.equal(payload.library.items.length, 2);
  } finally { await ctx.close(); }
});

test('rejects local intake on a Kindle library', async () => {
  const ctx = await start();
  try {
    const form = new FormData();
    form.append('books', new Blob([epubBytes()]), 'local.epub');
    const response = await ctx.call(`/api/v1/libraries/${LIB}/books/local`, { method: 'POST', body: form });
    assert.equal(response.status, 400);
  } finally { await ctx.close(); }
});
