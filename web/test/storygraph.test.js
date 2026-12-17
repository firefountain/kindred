import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesTopics, topicsOf } from '../src/library/storygraph.js';

const book = { storygraph: { warnings: { graphic: [{ name: 'Gore', count: 9 }], moderate: [{ name: 'Death', count: 3 }], minor: [{ name: 'Vomit', count: 1 }] } } };

test('what is in a book counts a lot and some, not passing mentions', () => {
  assert.deepEqual(topicsOf(book), ['Gore', 'Death']);
});

test('filters books with and without a topic', () => {
  assert.equal(matchesTopics(book, { with: ['Gore'] }), true);
  assert.equal(matchesTopics(book, { without: ['Gore'] }), false);
  assert.equal(matchesTopics(book, { without: ['Vomit'] }), true);
  assert.equal(matchesTopics({}, { without: ['Gore'] }), true);
  assert.equal(matchesTopics({}, { with: ['Gore'] }), false);
});
