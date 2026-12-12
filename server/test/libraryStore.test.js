import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLibraryStore, isSafeId } from '../src/libraryStore.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-libstore-'));
}

const silent = { error: () => {} };

test('a corrupt state file is moved aside, never silently overwritten', () => {
  const dir = tempDir();
  const stateFile = path.join(dir, 'kindred-state.json');
  fs.writeFileSync(stateFile, '{"libraries": {"lib_a": ');
  const messages = [];
  const store = createLibraryStore(dir, { logger: { error: message => messages.push(message) } });
  assert.deepEqual(store.list(), []);
  const quarantined = fs.readdirSync(dir).filter(name => name.startsWith('kindred-state.json.corrupt-'));
  assert.equal(quarantined.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, quarantined[0]), 'utf8'), '{"libraries": {"lib_a": ');
  assert.match(messages.join('\n'), /unreadable/);
  store.saveScan({ device: { serialNumber: 'X' }, items: [] });
  assert.equal(fs.readFileSync(path.join(dir, quarantined[0]), 'utf8'), '{"libraries": {"lib_a": ');
});

test('__proto__ / constructor ids never reach Object.prototype', () => {
  const dir = tempDir();
  const store = createLibraryStore(dir, { logger: silent });
  store.saveScan({ device: { serialNumber: 'X' }, items: [] });
  for (const id of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    assert.equal(store.get(id), null);
    assert.equal(store.setActive(id), null);
    assert.equal(store.rename(id, 'pwned'), null);
    assert.equal(store.updateLibrary(id, { polluted: true }), null);
    assert.equal(store.updateItem(id, 'x', { title: 'y' }), null);
  }
  assert.equal({}.name, undefined);
  assert.equal({}.polluted, undefined);
  assert.equal({}.lastOpenedAt, undefined);
  assert.equal(isSafeId('__proto__'), false);
  assert.equal(isSafeId('constructor'), false);
  assert.equal(isSafeId('lib_0123abcd'), true);
});

test('a JSON state file with a "__proto__" key stays inert', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'kindred-state.json'), '{"activeLibraryId":"__proto__","libraries":{"__proto__":{"id":"__proto__","items":[]}}}');
  const store = createLibraryStore(dir, { logger: silent });
  assert.equal(store.active()?.id, '__proto__');
  store.rename('__proto__', 'renamed');
  assert.equal({}.name, undefined);
});

test('caller-supplied metadataSource and provenance win over "Kindred edit"', () => {
  const dir = tempDir();
  const store = createLibraryStore(dir, { logger: silent });
  const library = store.saveScan({ device: { serialNumber: 'X' }, items: [{ id: 'i1', type: 'book', title: 'Old', authors: [] }] });
  let item = store.updateItem(library.id, 'i1', { publisher: 'P', metadataSource: { publisher: 'Open Library' } });
  assert.equal(item.metadataSource.publisher, 'Open Library');
  item = store.updateItem(library.id, 'i1', { isbn: '123', metadataProvenance: { isbn: { source: 'googleBooks' } } });
  assert.equal(item.metadataSource.isbn, 'googleBooks');
  item = store.updateItem(library.id, 'i1', { title: 'Typed' });
  assert.equal(item.metadataSource.title, 'Kindred edit');
});
