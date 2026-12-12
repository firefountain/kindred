import assert from 'node:assert/strict';
import test from 'node:test';
import { createWikidataPlugin } from '../src/index.js';

const item = (id, extra = {}) => ({ mainsnak: { datavalue: { value: { id } } }, ...extra });
const ENTITIES = {
  Q1: { id: 'Q1', labels: { en: { value: 'Neuromancer' } }, claims: { P50: [item('Q8')], P179: [item('Q9', { qualifiers: { P1545: [{ datavalue: { value: '1' } }] } })] } },
  Q2: { id: 'Q2', labels: { en: { value: 'Neuromancer' } }, claims: { P57: [item('Q7')] } },
  Q3: { id: 'Q3', labels: { en: { value: 'Neuromancer' } }, claims: { P50: [item('Q8')], P629: [item('Q1')] } },
  Q4: { id: 'Q4', labels: { en: { value: 'Neuromancer and philosophy' } }, claims: { P50: [item('Q8')] } },
  Q8: { id: 'Q8', labels: { en: { value: 'William Gibson' } } },
  Q9: { id: 'Q9', labels: { en: { value: 'Sprawl trilogy' } } },
};

test('finds the series and number from the work, not a film, edition or study of it', async () => {
  const plugin = createWikidataPlugin({ spacingMs: 0, fetch: async url => ({ ok: true, json: async () => (url.searchParams.get('action') === 'query'
    ? { query: { search: ['Q2', 'Q3', 'Q4', 'Q1'].map(title => ({ title })) } }
    : { entities: Object.fromEntries(url.searchParams.get('ids').split('|').map(id => [id, ENTITIES[id]])) }) }) });
  const found = await plugin.search({ title: 'Neuromancer', authors: ['William Gibson'] });
  assert.deepEqual(found.map(record => record.id), ['Q1']);
  const { authors, series, seriesIndex } = found[0].metadata;
  assert.deepEqual([authors, series, seriesIndex], [['William Gibson'], 'Sprawl trilogy', 1]);
});

test('returns nothing when the search is empty', async () => {
  const plugin = createWikidataPlugin({ spacingMs: 0, fetch: async () => ({ ok: true, json: async () => ({ query: { search: [] } }) }) });
  assert.deepEqual(await plugin.search({ title: 'Nothing' }), []);
  assert.deepEqual(await plugin.search({ isbn: '123' }), []);
});
