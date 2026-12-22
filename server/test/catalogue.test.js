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
  const vectors = new Float32Array(3 * 384);
  vectors[0] = 0.2; vectors[384] = 0.9; vectors[768] = 0.5;
  const query = new Array(384).fill(0); query[0] = 1;
  assert.deepEqual(nearest(vectors, 3, query, 2).map(([row]) => row), [1, 2]);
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
  const make = () => createCatalogue({ dir, hardcover, target: 10, perPage: 2, gapMs: 0, pause: async () => {}, makeEmbedder: fakeEmbedder });
  const first = make();
  const status = await first.build();
  assert.equal(status.books, 3);
  assert.equal(status.indexed, 3);
  assert.equal(status.phase, 'ready');
  const [best] = await first.search('women can no longer give birth');
  assert.equal(best.book.title, 'Midwife');
  assert.deepEqual(first.byIsbns(['111']).map(book => book.id), ['1']);

  const again = make();
  assert.equal(again.status().indexed, 3);
  await again.build();
  assert.equal(calls, 2); // nothing fetched twice
  assert.equal((await again.search('a zombie book'))[0].book.title, 'Walkers');
  fs.rmSync(dir, { recursive: true, force: true });
});
