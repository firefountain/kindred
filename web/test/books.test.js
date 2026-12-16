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

test('compareRows takes ISBN, publisher and language from one source and ignores spelling differences', () => {
  const answer = (value, source, confidence) => ({ value, source, confidence });
  const result = { decisions: [
    { field: 'isbn', winner: answer('1', 'openLibrary', 0.9), rejected: [answer('2', 'googleBooks', 0.8)] },
    { field: 'publisher', winner: answer('Ace', 'openLibrary', 0.9), rejected: [answer('Norma', 'googleBooks', 1)] },
    { field: 'language', winner: answer('en', 'openLibrary', 0.9), rejected: [answer('es', 'googleBooks', 1)] },
  ] };
  assert.deepEqual(compareRows({ language: 'nl' }, result).map(row => row.suggested), ['1', 'Ace', 'en']);
  assert.deepEqual(compareRows({ isbn: '2' }, result).map(row => row.suggested), ['Norma', 'es']);
  assert.deepEqual(compareRows({ isbn: '1', publisher: 'ACE', language: 'eng' }, result), []);
});

test('ago says how old a saved search is', async () => {
  const { ago } = await import('../src/library/books.js');
  const now = Date.parse('2026-12-12T12:00:00Z');
  assert.deepEqual(['2026-12-12T11:59:40Z', '2026-12-12T11:30:00Z', '2026-12-12T09:00:00Z', '2026-12-11T11:00:00Z', '2026-12-08T11:00:00Z'].map(date => ago(date, now)),
    ['just now', '30 minutes ago', '3 hours ago', 'yesterday', '4 days ago']);
});

test('reading time, percentages and the calendar', async () => {
  const { duration, percentText, readingDays } = await import('../src/library/books.js');
  assert.deepEqual([0, 20_000, 45 * 60_000, 60 * 60_000, 200 * 60_000, 605 * 60_000].map(duration), ['', '', '45 min', '1 h', '3 h 20 min', '10 h']);
  assert.deepEqual([0, 0.29, 0.999, 1].map(percentText), ['0%', '29%', '99%', '100%']);
  const days = readingDays({ '2026-12-10': 2, '2026-12-12': 0 }, new Date(2026, 11, 12));
  assert.equal(days.length, 181);
  assert.equal(new Date(`${days[0].date}T12:00`).getDay(), 1);
  assert.deepEqual(days.slice(-3), [{ date: '2026-12-10', read: true, marks: 2 }, { date: '2026-12-11', read: false, marks: 0 }, { date: '2026-12-12', read: true, marks: 0 }]);
});
