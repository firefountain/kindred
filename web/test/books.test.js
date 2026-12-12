import assert from 'node:assert/strict';
import test from 'node:test';
import { changedFields, compareRows, kindleIssues } from '../src/library/books.js';

const book = (id, over = {}) => ({ id, type: 'book', title: 'Neuromancer', authors: ['William Gibson'], format: 'EPUB', size: 100, fileName: `${id}.epub`, ...over });

test('kindleIssues flags second copies, leftovers and unidentified files once each', () => {
  const issues = kindleIssues([
    book('a'), book('b'),
    book('c', { title: 'tmp Dracula', fileName: 'tmp_Dracula.sdr', authors: [] }),
    book('d', { title: 'Dracula 7E23', authors: [] }),
    book('e', { format: 'KFX' }),
    book('f', { type: 'dictionary', authors: [] }),
  ]);
  assert.deepEqual(issues.map(issue => [issue.item.id, issue.kind]), [['b', 'duplicate'], ['c', 'leftover'], ['d', 'unknown']]);
});

test('kindleIssues keeps the copy that came from the shelf', () => {
  const shelf = [{ sync: { status: 'sent', filename: 'B.epub' } }];
  assert.deepEqual(kindleIssues([book('a'), book('b')], shelf).map(issue => issue.item.id), ['a']);
});

test('changedFields treats empty values alike', () => {
  assert.deepEqual(changedFields({ series: '', seriesIndex: null }, { series: null, seriesIndex: '', tags: [] }), []);
  assert.deepEqual(changedFields({ title: 'A' }, { title: 'B' }), ['title']);
});

test('compareRows offers a source value the resolver rejected, and only fills gaps by default', () => {
  const rows = compareRows({ title: 'Frankenstein', publisher: 'Mine', isbn: '' }, { decisions: [
    { field: 'title', winner: { value: 'Frankenstein', source: 'manual' }, rejected: [{ value: 'Frankenstein', source: 'openLibrary' }] },
    { field: 'publisher', winner: { value: 'Mine', source: 'manual' }, rejected: [{ value: 'Low', source: 'crossref', confidence: 0.5 }, { value: 'High', source: 'openLibrary', confidence: 0.9 }] },
    { field: 'isbn', winner: { value: '978', source: 'openLibrary', confidence: 1 }, rejected: [] },
  ] });
  assert.deepEqual(rows.map(row => [row.field, row.suggested, row.take]), [['isbn', '978', true], ['publisher', 'High', false]]);
  assert.equal(rows[1].other.value, 'Low');
});
