import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCrossrefSearchUrl,
  calculateCrossrefConfidence,
  createCrossrefPlugin,
  mapCrossrefWork,
} from '../src/index.js';

const WORK = {
  DOI: '10.5555/12345',
  title: ['World War Z'],
  subtitle: ['An Oral History of the Zombie War'],
  author: [{ given: 'Max', family: 'Brooks' }],
  publisher: 'Crown',
  abstract: '<jats:p>An oral history of a fictional global conflict.</jats:p>',
  ISBN: ['978-0-307-35193-7', '0-307-34660-9'],
  type: 'book',
};

test('builds a bibliographic book query', () => {
  const url = buildCrossrefSearchUrl({ title: 'World War Z', authors: ['Max Brooks'] }, { contact: 'dev@example.test' });
  assert.equal(url.pathname, '/works');
  assert.equal(url.searchParams.get('filter'), 'type:book');
  assert.equal(url.searchParams.get('query.bibliographic'), 'World War Z Max Brooks');
  assert.equal(url.searchParams.get('mailto'), 'dev@example.test');
});

test('maps a work and strips JATS markup from the abstract', () => {
  const result = mapCrossrefWork(WORK);
  assert.equal(result.providerId, 'crossref');
  assert.equal(result.metadata.title, 'World War Z');
  assert.deepEqual(result.metadata.authors, ['Max Brooks']);
  assert.equal(result.metadata.isbn, '9780307351937');
  assert.equal(result.metadata.description, 'An oral history of a fictional global conflict.');
  assert.ok(calculateCrossrefConfidence(WORK) > 0.6);
});

test('search maps payload and drops titleless works', async () => {
  const plugin = createCrossrefPlugin({
    fetch: async () => ({ ok: true, json: async () => ({ message: { items: [WORK, { DOI: 'x', title: [] }] } }) }),
  });
  const results = await plugin.search({ title: 'World War Z' });
  assert.equal(results.length, 1);
  assert.equal(results[0].metadata.title, 'World War Z');
  assert.equal(plugin.id, 'crossref');
  assert.equal(plugin.priority, 550);
});

test('surfaces non-OK responses', async () => {
  const plugin = createCrossrefPlugin({ fetch: async () => ({ ok: false, status: 500 }) });
  await assert.rejects(() => plugin.search({ title: 'x' }), /status 500/);
});
