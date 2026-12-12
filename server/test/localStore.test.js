import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import AdmZip from 'adm-zip';
import { createLibraryStore } from '../src/libraryStore.js';
import { createLocalStore } from '../src/localStore.js';

function fixture({ cover = true } = {}) {
  const zip = new AdmZip();
  zip.addFile('mimetype', Buffer.from('application/epub+zip'));
  zip.addFile('META-INF/container.xml', Buffer.from(`<?xml version="1.0"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`));
  if (cover) zip.addFile('OEBPS/cover.jpg', Buffer.from([1, 2, 3, 4]));
  zip.addFile('OEBPS/chapter.xhtml', Buffer.from('<html xmlns="http://www.w3.org/1999/xhtml"><body>Hello</body></html>'));
  zip.addFile('OEBPS/content.opf', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="book-id" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">9780307351937</dc:identifier>
    <dc:title>Old title</dc:title>
    <dc:creator>Old Author</dc:creator>
    <dc:language>en</dc:language>
    ${cover ? '<meta name="cover" content="cover-image"/>' : ''}
  </metadata>
  <manifest>
    ${cover ? '<item id="cover-image" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>' : ''}
    <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="chapter"/></spine>
</package>`));
  return zip.toBuffer();
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-local-'));
  const store = createLibraryStore(dir);
  return { dir, store };
}

test('adds a book to the local shelf and writes enriched metadata', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
  try {
    const { dir, store } = setup();
    const local = createLocalStore(store, { dataDir: dir });

    const { duplicate, item } = await local.addBook({
      buffer: fixture(),
      md5: 'a'.repeat(32),
      fileName: 'Old title.epub',
      searchResult: { coverUrl: '' },
    });

    assert.equal(duplicate, false);
    assert.equal(item.title, 'Old title');
    assert.deepEqual(item.authors, ['Old Author']);
    assert.equal(item.type, 'book');
    assert.equal(item.sync.status, 'local');
    assert.equal(item.writeback.verified, true);
    assert.ok(fs.existsSync(local.bookPath(item)));

    const shelf = store.get(local.shelfId);
    assert.equal(shelf.kind, 'local');
    assert.equal(shelf.items.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('dedupes by md5 and source hash', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
  try {
    const { dir, store } = setup();
    const local = createLocalStore(store, { dataDir: dir });
    const first = await local.addBook({ buffer: fixture(), md5: 'b'.repeat(32), fileName: 'a.epub' });
    const second = await local.addBook({ buffer: fixture(), md5: 'b'.repeat(32), fileName: 'a.epub' });
    assert.equal(second.duplicate, true);
    assert.equal(second.item.id, first.item.id);
    assert.equal(store.get(local.shelfId).items.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('falls back to an archive cover when the EPUB has none', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
  try {
    const { dir, store } = setup();
    const local = createLocalStore(store, {
      dataDir: dir,
      fetchImage: async () => Buffer.from([9, 9, 9]),
    });
    const { item } = await local.addBook({
      buffer: fixture({ cover: false }),
      md5: 'c'.repeat(32),
      fileName: 'bare.epub',
      searchResult: { coverUrl: 'https://example.test/cover.jpg' },
    });
    assert.match(item.coverUrl, /\/api\/v1\/store\/media\//);
    assert.equal(item.metadataSource.coverUrl, 'annas-archive');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('removes a book and its files', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
  try {
    const { dir, store } = setup();
    const local = createLocalStore(store, { dataDir: dir });
    const { item } = await local.addBook({ buffer: fixture(), md5: 'd'.repeat(32), fileName: 'gone.epub' });
    const file = local.bookPath(item);
    local.removeBook(item.id);
    assert.equal(fs.existsSync(file), false);
    assert.equal(store.get(local.shelfId).items.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('moves the shelf to a chosen folder, and leaves it alone when a copy fails', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
  try {
    const { dir, store } = setup();
    let chosen = '';
    const local = createLocalStore(store, { dataDir: dir, booksDir: () => chosen });
    const remember = value => { chosen = value; };
    const { item } = await local.addBook({ buffer: fixture(), md5: 'e'.repeat(32), fileName: 'a.epub' });
    // A book saved before paths were remembered, named by its id.
    const legacy = path.join(dir, 'local-books', `${item.id}.epub`);
    fs.renameSync(item.path, legacy);
    store.updateLibrary(local.shelfId, { items: [{ ...item, path: undefined }] });

    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-chosen-'));
    const theirs = path.join(folder, 'Old title - Old Author.epub');
    fs.writeFileSync(theirs, 'not Kindred\'s');

    assert.throws(() => local.moveBooks(folder, () => { throw new Error('disk full'); }), /disk full/);
    assert.deepEqual(fs.readdirSync(folder), [path.basename(theirs)]);
    assert.ok(local.readBookFile(item.id));
    assert.throws(() => local.moveBooks(path.join(folder, 'nope'), remember), /cannot save/);

    assert.deepEqual(local.moveBooks(folder, remember), { moved: 1, missing: 0 });
    assert.equal(fs.readFileSync(theirs, 'utf8'), 'not Kindred\'s');
    assert.equal(local.bookPath(local.items()[0]), path.join(folder, 'Old title - Old Author 2.epub'));
    assert.ok(local.readBookFile(item.id));
    assert.equal(fs.existsSync(legacy), false);
    assert.deepEqual(local.moveBooks(folder, remember), { moved: 0, missing: 0 });

    fs.rmSync(folder, { recursive: true });
    await assert.rejects(local.addBook({ buffer: fixture({ cover: false }), md5: 'f'.repeat(32) }), /cannot save/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
