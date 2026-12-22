import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesTopics, topicsOf } from '../src/library/storygraph.js';

const book = { storygraph: { warnings: { graphic: [{ name: 'Gore', count: 9 }], moderate: [{ name: 'Death', count: 3 }], minor: [{ name: 'Vomit', count: 1 }] } } };

test('what is in a book counts a lot and some, not passing mentions', () => {
  assert.deepEqual(topicsOf(book), ['Death', 'Gore']);
});

test('filters books with and without a topic', () => {
  assert.equal(matchesTopics(book, { with: ['Gore'] }), true);
  assert.equal(matchesTopics(book, { without: ['Gore'] }), false);
  assert.equal(matchesTopics(book, { without: ['Vomit'] }), true);
  assert.equal(matchesTopics({}, { without: ['Gore'] }), true);
  assert.equal(matchesTopics({}, { with: ['Gore'] }), false);
});

test('merges topics from StoryGraph, Hardcover and DoesTheDogDie', async () => {
  const { topicSources, moodsOf } = await import('../src/library/storygraph.js');
  const item = {
    storygraph: { warnings: { graphic: [{ name: 'Gore' }], moderate: [], minor: [{ name: 'Vomit' }] } },
    hardcover: { warnings: [{ name: 'gore', count: 2 }, { name: 'zombie themes', count: 1 }], moods: { dark: 5 } },
    ddd: { yes: [{ name: 'A dog dies', yes: 3, no: 0 }] },
  };
  assert.deepEqual(topicSources(item).map(({ name, sources, details }) => ({ name, sources, details })), [
    { name: 'Gore', sources: ['StoryGraph', 'Hardcover'], details: [] },
    { name: 'Animal death', sources: ['DoesTheDogDie'], details: ['A dog dies'] },
    { name: 'Zombie themes', sources: ['Hardcover'], details: [] },
  ]);
  assert.equal(matchesTopics(item, { with: ['zombie themes', 'A dog dies'] }), true);
  assert.equal(matchesTopics(item, { with: ['Vomit', 'A dog dies'], any: true }), true);
  assert.equal(matchesTopics(item, { without: ['a dog dies'] }), false);
  assert.deepEqual(moodsOf({ hardcover: { moods: { dark: 10, tense: 6, funny: 2 } } }), ['dark', 'tense']);
});
