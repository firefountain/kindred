import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/index.js';
import { securityConfig } from '../src/security.js';
import { deleteBookFromKindle } from '../src/kindleMtp.js';
import { createFakeKindle } from './support/fakeMtp.js';

const quiet = () => {
  const original = { log: console.log, warn: console.warn };
  console.log = () => {}; console.warn = () => {};
  return () => Object.assign(console, original);
};

test('deleteBookFromKindle removes the file by its scanned handle', async () => {
  const restore = quiet();
  try {
    const { device, FakeMtp } = createFakeKindle({ files: { 'documents/keep.epub': 'k', 'documents/gone.epub': 'g' } });
    const target = [...device.objects.values()].find(object => object.name === 'gone.epub');
    const result = await deleteBookFromKindle({ handle: target.handle, fileName: 'gone.epub', relativePath: 'gone.epub', Mtp: FakeMtp });
    assert.equal(result.verified, true);
    const names = [...device.objects.values()].map(object => object.name);
    assert.ok(!names.includes('gone.epub'));
    assert.ok(names.includes('keep.epub'));
    assert.equal(device.openSessions, 0);
  } finally { restore(); }
});

test('deleteBookFromKindle re-finds the file by path when the handle now names another file', async () => {
  const restore = quiet();
  try {
    const { device, FakeMtp } = createFakeKindle({ files: { 'documents/keep.epub': 'k', 'documents/gone.epub': 'g' } });
    const keep = [...device.objects.values()].find(object => object.name === 'keep.epub');
    // Stale handle pointing at a different file must not delete that file.
    await deleteBookFromKindle({ handle: keep.handle, fileName: 'gone.epub', relativePath: 'gone.epub', Mtp: FakeMtp });
    const names = [...device.objects.values()].map(object => object.name);
    assert.ok(names.includes('keep.epub'));
    assert.ok(!names.includes('gone.epub'));
  } finally { restore(); }
});

test('deleteBookFromKindle takes the notes folder with the book, and nothing else', async () => {
  const restore = quiet();
  try {
    const { device, FakeMtp } = createFakeKindle({ files: {
      'documents/Dune.mobi': 'd', 'documents/Dune.sdr/a.azw3f': 'n', 'documents/Dune.sdr/assets/b.kfx': 'n', 'documents/Dune.sdr/res/nameless': 'n',
      'documents/Dune Messiah.mobi': 'm', 'documents/Dune Messiah.sdr/a.azw3f': 'n',
      'documents/Two.epub': 'e', 'documents/Two.mobi': 'm', 'documents/Two.sdr/a.azw3f': 'n',
      'documents/My Clippings.txt': 'c', 'documents/My Clippings.sdr/a.yjf': 'n',
    } });
    const names = () => [...device.objects.values()].map(object => object.name);
    const remove = fileName => deleteBookFromKindle({ fileName, relativePath: fileName, Mtp: FakeMtp });
    await remove('Dune.mobi');
    assert.deepEqual(names().filter(name => /^(Dune|assets|b\.kfx|res|nameless)/.test(name)), ['Dune Messiah.mobi', 'Dune Messiah.sdr']);
    await remove('Two.epub');
    assert.deepEqual(names().filter(name => name.startsWith('Two')), ['Two.mobi', 'Two.sdr'], 'notes stay while another copy uses them');
    await assert.rejects(remove('Two.sdr'), /belongs to a book/);
    await remove('My Clippings.sdr');
    assert.deepEqual(names().filter(name => name.startsWith('My')), ['My Clippings.txt']);
    assert.equal(device.openSessions, 0);
  } finally { restore(); }
});

test('deleteBookFromKindle refuses folders and reports missing files', async () => {
  const restore = quiet();
  try {
    const { device, FakeMtp } = createFakeKindle({ files: { 'documents/a.epub': 'a' } });
    const documents = [...device.objects.values()].find(object => object.name === 'documents');
    await assert.rejects(
      deleteBookFromKindle({ handle: documents.handle, fileName: 'documents', relativePath: '', Mtp: FakeMtp }),
      /no longer on the Kindle|folder/,
    );
    await assert.rejects(
      deleteBookFromKindle({ handle: 9999, fileName: 'missing.epub', relativePath: 'missing.epub', Mtp: FakeMtp }),
      error => error.code === 'NOT_FOUND',
    );
    assert.ok([...device.objects.values()].some(object => object.name === 'documents'));
  } finally { restore(); }
});

const SHELF = 'lib_local';
const KINDLE = 'lib_kindle';

async function start({ kindle = {}, shelfItems = [], kindleItems = [] } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-moves-'));
  fs.writeFileSync(path.join(dataDir, 'kindred-state.json'), JSON.stringify({
    version: 1,
    activeLibraryId: SHELF,
    libraries: {
      [SHELF]: { id: SHELF, name: 'Shelf', kind: 'local', items: shelfItems },
      [KINDLE]: { id: KINDLE, name: 'Kindle', kind: 'kindle-mtp', items: kindleItems },
    },
    jobs: {},
  }));
  let created;
  const fakeLocal = {
    get shelfId() { return SHELF; },
    ensureShelf() {},
    items: () => created.store.get(SHELF)?.items || [],
    readBookFile: id => {
      const item = (created.store.get(SHELF)?.items || []).find(value => value.id === id);
      return item ? { item, buffer: Buffer.from('not really an epub') } : null;
    },
  };
  const toKindle = async ({ fileName, bytes }) => ({ filename: fileName.replace('.epub', '.mobi'), bytes });
  created = createApp({ dataDir, kindle, toKindle, local: fakeLocal, security: securityConfig({}) });
  const server = await new Promise(resolve => { const s = created.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { ...created, call: (route, init = {}) => fetch(`${base}${route}`, init), close: () => new Promise(resolve => server.close(resolve)) };
}

test('send copies a shelf book to the Kindle, marks it and refreshes the Kindle list', async () => {
  const uploads = [];
  const ctx = await start({
    shelfItems: [{ id: 'b1', type: 'book', title: 'Dune', authors: ['Frank Herbert'], coverUrl: '/dune.jpg', fileName: 'Dune.epub' }],
    kindle: {
      uploadBookToKindle: async ({ filename }) => { uploads.push(filename); return { verified: true, handle: 7, filename }; },
      scanKindleMtp: async () => ({ device: { connected: true, id: 'kindle-1', name: 'Kindle' }, items: [{ id: 'k1', type: 'book', title: 'dune mobi', authors: [], fileName: 'Dune.mobi', metadataSource: { title: 'device filename', authors: 'missing' } }], calibre: { entries: [] } }),
    },
  });
  try {
    const res = await ctx.call(`/api/v1/libraries/${SHELF}/items/b1/send`, { method: 'POST' });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(uploads, ['Dune.mobi']);
    assert.equal(body.item.sync.status, 'sent');
    assert.equal(body.item.sync.filename, 'Dune.mobi');
    const [onKindle] = body.kindle.items;
    assert.deepEqual([onKindle.title, onKindle.authors, onKindle.coverUrl], ['Dune', ['Frank Herbert'], '/dune.jpg'], 'the Kindle list shows the shelf details');
    assert.equal(body.warning, '');
  } finally { await ctx.close(); }
});

test('send still succeeds when the follow-up scan fails, with a warning', async () => {
  const ctx = await start({
    shelfItems: [{ id: 'b1', type: 'book', title: 'Dune', fileName: 'Dune.epub' }],
    kindle: {
      uploadBookToKindle: async ({ filename }) => ({ verified: true, handle: 7, filename }),
      scanKindleMtp: async () => { throw new Error('USB busy'); },
    },
  });
  try {
    const res = await ctx.call(`/api/v1/libraries/${SHELF}/items/b1/send`, { method: 'POST' });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.kindle, null);
    assert.match(body.warning, /USB busy/);
  } finally { await ctx.close(); }
});

test('send refuses Kindle items', async () => {
  const ctx = await start({ kindleItems: [{ id: 'k1', type: 'book', title: 'X', fileName: 'X.epub' }] });
  try {
    const res = await ctx.call(`/api/v1/libraries/${KINDLE}/items/k1/send`, { method: 'POST' });
    assert.equal(res.status, 400);
  } finally { await ctx.close(); }
});

test('removing from the Kindle deletes the file, drops the item and clears the shelf mark', async () => {
  const deleted = [];
  const ctx = await start({
    shelfItems: [{ id: 'b1', type: 'book', title: 'Dune', fileName: 'Dune.epub', sync: { status: 'sent', filename: 'Dune.epub' } }],
    kindleItems: [
      { id: 'k1', type: 'book', title: 'Dune', fileName: 'Dune.epub', mtpHandle: 7, relativePath: 'Dune.epub' },
      { id: 'k2', type: 'book', title: 'Other', fileName: 'Other.epub', mtpHandle: 8, relativePath: 'Other.epub' },
    ],
    kindle: { deleteBookFromKindle: async args => { deleted.push(args); return { deleted: true, verified: true }; } },
  });
  try {
    const res = await ctx.call(`/api/v1/libraries/${KINDLE}/items/k1/device`, { method: 'DELETE' });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(deleted, [{ handle: 7, fileName: 'Dune.epub', relativePath: 'Dune.epub' }]);
    assert.deepEqual(body.kindle.items.map(item => item.id), ['k2']);
    assert.equal(ctx.store.get(SHELF).items[0].sync.status, 'local');
  } finally { await ctx.close(); }
});

test('removing a book that is already gone drops it from the list with 404', async () => {
  const ctx = await start({
    kindleItems: [{ id: 'k1', type: 'book', title: 'Gone', fileName: 'Gone.epub', mtpHandle: 7 }],
    kindle: { deleteBookFromKindle: async () => { const error = new Error('"Gone.epub" is no longer on the Kindle'); error.code = 'NOT_FOUND'; throw error; } },
  });
  try {
    const res = await ctx.call(`/api/v1/libraries/${KINDLE}/items/k1/device`, { method: 'DELETE' });
    const body = await res.json();
    assert.equal(res.status, 404);
    assert.deepEqual(body.kindle.items, []);
  } finally { await ctx.close(); }
});

test('removing from the Kindle refuses shelf libraries', async () => {
  const ctx = await start({ shelfItems: [{ id: 'b1', type: 'book', title: 'Dune' }] });
  try {
    const res = await ctx.call(`/api/v1/libraries/${SHELF}/items/b1/device`, { method: 'DELETE' });
    assert.equal(res.status, 400);
  } finally { await ctx.close(); }
});
