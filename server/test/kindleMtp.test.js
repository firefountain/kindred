import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createFakeKindle } from './support/fakeMtp.js';
import {
  sendObjectTimeoutMs,
  syncCalibreMetadataToKindle,
  uploadBookToKindle,
} from '../src/kindleMtp.js';

const quiet = () => {
  const original = { log: console.log, warn: console.warn };
  console.log = () => {}; console.warn = () => {};
  return () => Object.assign(console, original);
};

const entries = [
  { uuid: 'u-1', title: 'Old Title', authors: ['Ann Author'], lpath: 'documents/old.epub', tags: [] },
  { uuid: 'u-2', title: 'Other Book', authors: ['Bob'], lpath: 'documents/other.epub', tags: [] },
];
const original = JSON.stringify(entries);
const library = {
  items: [{ id: 'i1', type: 'book', calibreUuid: 'u-1', title: 'New Title', authors: ['Ann Author'], tags: [] }],
};

test('metadata.calibre sync writes, verifies in a fresh session and never overlaps sessions', async () => {
  const restore = quiet();
  try {
    const { device, FakeMtp } = createFakeKindle({ files: { 'metadata.calibre': original } });
    const result = await syncCalibreMetadataToKindle({ library, dryRun: false, Mtp: FakeMtp });
    assert.equal(result.verified, true);
    const [file] = device.rootFiles('metadata.calibre');
    assert.equal(result.newHandle, file.handle);
    assert.equal(JSON.parse(device.text(file.bytes))[0].title, 'New Title');
    assert.equal(device.maxConcurrentSessions, 1);
    assert.equal(device.openSessions, 0);
  } finally { restore(); }
});

test('failed verification deletes the new file and restores the original in a new session', async () => {
  const restore = quiet();
  try {
    const { device, FakeMtp } = createFakeKindle({ files: { 'metadata.calibre': original } });
    // The first write lands corrupted; the rollback write is stored faithfully.
    let writes = 0;
    device.onStore = (_name, bytes) => (writes++ === 0 ? new TextEncoder().encode('[]') : bytes);
    const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-mtp-'));
    await assert.rejects(
      syncCalibreMetadataToKindle({ library, dryRun: false, backupDir, Mtp: FakeMtp }),
      /verification failed.*Original metadata\.calibre was restored/,
    );
    const files = device.rootFiles('metadata.calibre');
    assert.equal(files.length, 1, 'exactly one metadata.calibre remains');
    assert.equal(device.text(files[0].bytes), original);
    assert.equal(device.maxConcurrentSessions, 1);
    assert.equal(device.openSessions, 0);
    assert.equal(fs.readdirSync(backupDir).length, 1);
  } finally { restore(); }
});

test('dry run closes its session and changes nothing', async () => {
  const restore = quiet();
  try {
    const { device, FakeMtp } = createFakeKindle({ files: { 'metadata.calibre': original } });
    const preview = await syncCalibreMetadataToKindle({ library, dryRun: true, Mtp: FakeMtp });
    assert.equal(preview.changedEntries, 1);
    assert.equal(device.text(device.rootFiles('metadata.calibre')[0].bytes), original);
    assert.equal(device.openSessions, 0);
    assert.ok(!device.log.includes('DeleteObject'));
  } finally { restore(); }
});

test('upload reads the SendObjectInfo response for its own transaction, not a stale one', async () => {
  const restore = quiet();
  try {
    const { device, FakeMtp } = createFakeKindle({ files: { 'documents/existing.epub': 'x' } });
    const result = await uploadBookToKindle({ filename: 'New Book.epub', bytes: new Uint8Array([1, 2, 3]), Mtp: FakeMtp });
    const stored = [...device.objects.values()].find(object => object.name === 'New Book.epub');
    assert.ok(stored);
    assert.equal(result.handle, stored.handle);
    assert.equal(result.verified, true);
    assert.equal(device.openSessions, 0);
  } finally { restore(); }
});

test('SendObject timeout scales with the file size', () => {
  assert.equal(sendObjectTimeoutMs(0), 60_000);
  assert.equal(sendObjectTimeoutMs(1), 61_000);
  assert.equal(sendObjectTimeoutMs(200 * 1024 * 1024), 160_000);
});
