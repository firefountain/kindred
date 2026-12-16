import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import AdmZip from 'adm-zip';
import { createStoreRouter } from '../src/storeApi.js';

function epub() {
  const zip = new AdmZip();
  zip.addFile('mimetype', Buffer.from('application/epub+zip'));
  zip.addFile('META-INF/container.xml', Buffer.from(`<?xml version="1.0"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`));
  zip.addFile('OEBPS/ch.xhtml', Buffer.from('<html xmlns="http://www.w3.org/1999/xhtml"><body>Hi</body></html>'));
  zip.addFile('OEBPS/content.opf', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="id" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">9780307351937</dc:identifier><dc:title>T</dc:title><dc:language>en</dc:language></metadata>
  <manifest><item id="ch" href="ch.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="ch"/></spine>
</package>`));
  return zip.toBuffer();
}

function setup(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-store-'));
  fs.writeFileSync(path.join(dir, 'annas.json'), JSON.stringify({ key: 'secret' }));

  const added = [];
  const local = {
    shelfId: 'lib_local',
    async addBook(input) {
      const item = { id: input.md5, title: 'Downloaded', fileName: input.fileName };
      added.push(input);
      return { duplicate: false, item };
    },
    readBookFile: id => (id === 'book1' ? { item: { id: 'book1', fileName: 'book1.epub', title: 'Book' }, buffer: epub() } : null),
    removeBook: id => (id === 'book1' ? { id } : null),
  };

  const provider = {
    async status() { return { configured: true, loggedIn: true, reachable: true }; },
    async login() { return true; },
    findCached(md5) { return { md5, title: 'Found', coverUrl: '' }; },
    async search(query) { return { source: 'annas-archive', results: [{ md5: 'a'.repeat(32), title: query }] }; },
    async download(md5) {
      return { buffer: Buffer.from('book-bytes'), md5, sha256: 'sha', size: 10, filename: 'found.epub', via: 'fast' };
    },
  };

  const toKindle = async ({ fileName, bytes }) => ({ filename: fileName, bytes });
  const uploads = [];
  const upload = async args => { uploads.push(args); return { verified: true, filename: args.filename }; };

  const store = {
    get: id => (id === 'lib_local' ? { id, items: [{ id: 'book1' }] } : null),
    updateItem: (libraryId, itemId, patch) => ({ id: itemId, ...patch }),
  };

  const app = express();
  app.use('/api/v1/store', createStoreRouter({
    dataDir: dir,
    store,
    provider,
    local,
    upload, toKindle,
    lock: task => task(),
    ...overrides,
  }));
  return { app, dir, added, uploads };
}

async function start(app) {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise(resolve => server.close(resolve)) };
}

test('reports status and shelf counts', async () => {
  const { app } = setup();
  const { base, close } = await start(app);
  try {
    const response = await fetch(`${base}/api/v1/store/status`);
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.keyConfigured, true);
    assert.equal(payload.shelfItems, 1);
  } finally { await close(); }
});

test('search proxies provider results', async () => {
  const { app } = setup();
  const { base, close } = await start(app);
  try {
    const response = await fetch(`${base}/api/v1/store/search?q=dune`);
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.results[0].title, 'dune');
  } finally { await close(); }
});

test('download runs in the background and reports completion', async () => {
  const { app, added } = setup();
  const { base, close } = await start(app);
  try {
    const response = await fetch(`${base}/api/v1/store/downloads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ md5: 'a'.repeat(32), title: 'Found' }),
    });
    assert.equal(response.status, 202);

    let job = null;
    for (let index = 0; index < 60; index += 1) {
      const list = await (await fetch(`${base}/api/v1/store/downloads`)).json();
      job = list.downloads[0];
      if (job && job.status !== 'queued' && job.status !== 'downloading') break;
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.equal(job.status, 'done');
    assert.equal(added.length, 1);
    assert.equal(added[0].fileName, 'found.epub');
  } finally { await close(); }
});

test('still queues downloads without a key (slow path)', async () => {
  const { app, dir } = setup();
  fs.writeFileSync(path.join(dir, 'annas.json'), JSON.stringify({ key: '' }));
  const { base, close } = await start(app);
  try {
    const response = await fetch(`${base}/api/v1/store/downloads`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ md5: 'a'.repeat(32) }),
    });
    assert.equal(response.status, 202);
  } finally { await close(); }
});

test('builds a publication edition into the local shelf', async () => {
  const publicationProvider = {
    list: () => [{ id: 'publico', name: 'Público', language: 'pt-PT' }],
    build: async () => ({ buffer: Buffer.from(epub()), fileName: 'edition.epub', title: 'Público — today', publication: 'publico', count: 3 }),
  };
  const { app, added } = setup({ publications: publicationProvider });
  const { base, close } = await start(app);
  try {
    const response = await fetch(`${base}/api/v1/store/publications/publico/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const payload = await response.json();
    assert.equal(response.status, 201);
    assert.equal(payload.edition.count, 3);
    assert.equal(added[0].type, 'periodical');
  } finally { await close(); }
});

test('builds a print edition PDF into the shelf', async () => {
  const publicationProvider = {
    list: () => [],
    listPrint: () => [{ id: 'publico-lisboa', name: 'Público — Lisboa' }],
    buildPrint: async () => ({ buffer: Buffer.from('%PDF-1.4'), fileName: 'paper.pdf', title: 'Público — Lisboa — today', format: 'PDF', count: 8, cover: Buffer.from('c'), language: 'pt-PT' }),
  };
  const { app, added } = setup({ publications: publicationProvider });
  const { base, close } = await start(app);
  try {
    const response = await fetch(`${base}/api/v1/store/publications/print/publico-lisboa/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const payload = await response.json();
    assert.equal(response.status, 201);
    assert.equal(payload.edition.count, 8);
    assert.equal(added[0].format, 'PDF');
  } finally { await close(); }
});

test('send prepares and uploads a shelf book', async () => {
  const { app, uploads } = setup();
  const { base, close } = await start(app);
  try {
    const response = await fetch(`${base}/api/v1/store/items/book1/send`, { method: 'POST' });
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(uploads.length, 1);
    assert.equal(payload.item.sync.status, 'sent');
  } finally { await close(); }
});
