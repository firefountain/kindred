import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalogue, nearest } from '../src/catalogue.js';

// A stand-in model: a word's presence lights its own dimension.
const WORDS = ['birth', 'zombie', 'romance', 'baker'];
const fakeEmbedder = async () => async texts => texts.map(text => {
  const row = new Array(384).fill(0);
  WORDS.forEach((word, index) => { if (text.toLowerCase().includes(word)) row[index] = 1; });
  const length = Math.hypot(...row) || 1;
  return row.map(value => value / length);
});

test('nearest keeps the best matches, best first', () => {
  const vectors = new Int8Array(4 * 384);
  const scales = new Float32Array([0.002, 0.007, 0.004, 0.001]);
  vectors[0] = 100; vectors[384] = 127; vectors[768] = 127; vectors[1152] = 127;
  const query = new Array(384).fill(0); query[0] = 1;
  assert.deepEqual(nearest(vectors, scales, 4, query, 2).map(([row]) => row), [1, 2]);
});

test('fills from Hardcover, indexes, finds by meaning, and resumes after a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-catalogue-'));
  const pages = [
    [{ id: '1', title: 'Midwife', authors: ['M'], description: 'No woman survives giving birth.', isbns: ['111'] },
      { id: '2', title: 'Walkers', authors: ['W'], description: 'A zombie outbreak.' }],
    [{ id: '3', title: 'Buns', authors: ['B'], description: 'A baker finds romance.' }],
  ];
  let calls = 0;
  const hardcover = () => ({ discover: async (_, { page }) => { calls += 1; return { books: pages[page - 1] || [] }; } });
  const make = () => createCatalogue({ dir, hardcover, perPage: 2, gapMs: 0, pause: async () => {}, makeEmbedder: fakeEmbedder });
  const first = make();
  const status = await first.build();
  assert.equal(status.books, 3);
  assert.equal(status.indexed, 3);
  assert.equal(status.phase, 'ready');
  assert.equal(status.done, true);
  const [best] = await first.search('women can no longer give birth');
  assert.equal(best.book.title, 'Midwife');
  assert.equal(best.book.description, 'No woman survives giving birth.'); // read back from disk

  const again = make();
  assert.equal(again.status().indexed, 3);
  await again.build();
  assert.equal(calls, 2); // done: nothing fetched again within the week
  assert.equal((await again.search('a zombie book'))[0].book.title, 'Walkers');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a fill that hangs is given up and started again; a stop part-way through a write is cut off', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-catalogue-'));
  let clock = 0;
  let hang = true;
  const hardcover = () => ({ discover: async () => {
    if (hang) return new Promise(() => {}); // the computer slept mid-request
    return { books: [{ id: '7', title: 'Seven', authors: [], description: 'A zombie walks.' }] };
  } });
  const catalogue = createCatalogue({ dir, hardcover, perPage: 2, gapMs: 0, now: () => clock, pause: async () => {}, fetchTimeoutMs: 1e9, makeEmbedder: fakeEmbedder });
  catalogue.build();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(catalogue.status().running, true);
  clock = 11 * 60_000;
  hang = false;
  const status = await catalogue.revive();
  assert.equal(status.books, 1);
  assert.equal(status.indexed, 1);

  fs.appendFileSync(path.join(dir, 'catalogue', 'books.jsonl'), '{"id":"8","tit');
  const reloaded = createCatalogue({ dir, hardcover: () => null, makeEmbedder: fakeEmbedder });
  assert.equal(reloaded.status().books, 1);
  assert.equal((await reloaded.search('zombie'))[0].book.title, 'Seven');
  fs.rmSync(dir, { recursive: true, force: true });
});
