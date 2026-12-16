import assert from 'node:assert/strict';
import test from 'node:test';
import { authorName, collapseSeries, createStoryGraphShelf, lookupQueries, tasteFrom, tasteScore, titleFit } from '../src/storygraphShelf.js';

test('asks StoryGraph with cleaned titles and flipped author names', () => {
  assert.equal(authorName('Hawkins, Rich'), 'Rich Hawkins');
  assert.equal(authorName('Octavia E. Butler'), 'Octavia E. Butler');
  const queries = lookupQueries({ title: 'The Plague Series (Book 1): The Last Plague', authors: ['Hawkins, Rich'] }).map(entry => entry.query);
  assert.ok(queries.includes('The Last Plague Rich Hawkins'), queries.join(' / '));
});

test('fits titles loosely but not blindly', () => {
  assert.equal(titleFit('The Last', 'The Last'), 3);
  assert.equal(titleFit('Pilgrimage to Hell: Deathlands, Book 1', 'Pilgrimage To Hell'), 2);
  assert.equal(titleFit('Something Else', 'The Last Plague'), 0);
});

test('collapses runs of a series', () => {
  const books = ['Ajin, Volume 17', 'Ajin, Volume 16', 'Fruit Fly'].map(title => ({ title, authors: ['A'] }));
  assert.deepEqual(collapseSeries(books).map(book => book.title), ['Ajin, Volume 17', 'Fruit Fly']);
});

test('weighs finished books up and abandoned ones down', () => {
  const now = Date.parse('2026-12-16');
  const taste = tasteFrom([
    { record: { percent: 1 }, insight: { moods: { dark: 90, funny: 10 }, pace: { fast: 70, slow: 30 } } },
    { record: { percent: 0.1, lastReadAt: now - 90 * 86_400_000 }, insight: { moods: { funny: 80 } } },
    { record: { percent: null }, insight: { moods: { sad: 99 } } },
  ], now);
  assert.equal(taste.books, 2);
  assert.equal(taste.finished, 1);
  assert.equal(taste.moods[0][0], 'dark');
  assert.ok(!taste.moods.some(([mood]) => mood === 'funny' || mood === 'sad'));
  assert.deepEqual(tasteScore({ moods: ['dark', 'sad'], pace: 'fast' }, taste), { score: 0.9 + 0.5, shared: ['dark'], pace: 'fast' });
});

function fixture({ remote = new Map(), kindred = {}, synced = null, theirProgress = null }) {
  const items = [{ id: 'i1', type: 'book', title: 'The Last', authors: ['Hanna Jameson'], storygraphId: 'sg-1', storygraphSynced: synced }];
  const calls = [];
  const store = {
    read: () => ({ libraries: { local: { id: 'local', kind: 'local', items } } }),
    updateItem: (_library, id, patch) => { Object.assign(items.find(item => item.id === id), patch); calls.push(['update', patch.storygraphStatus]); },
  };
  const reading = {
    view: () => ({ books: [{ itemIds: ['i1'], ...kindred }] }),
    setPercent: (_item, _library, percent, by) => calls.push(['kindred', percent, by]),
  };
  const sg = {
    account: async () => 'reader',
    list: async kind => [...remote].filter(([, status]) => ({ 'to-read': 'to-read', 'currently-reading': 'currently-reading', 'books-read': 'read', 'did-not-finish': 'did-not-finish' })[kind] === status).map(([id]) => ({ id, title: 'The Last', authors: ['Hanna Jameson'] })),
    setStatus: async (id, status) => calls.push(['status', id, status]),
    progress: async () => (theirProgress == null ? null : { percent: theirProgress }),
    setProgress: async (id, percent) => calls.push(['progress', id, percent]),
  };
  const shelf = createStoryGraphShelf({ store, reading, provider: () => sg, pause: async () => {}, gapMs: 0 });
  return { shelf, calls, items };
}

test('pushes a book you are reading in Kindred, with its progress', async () => {
  const { shelf, calls, items } = fixture({ kindred: { status: 'reading', percent: 0.4 }, theirProgress: 0 });
  await shelf.sync();
  assert.deepEqual(calls.filter(call => call[0] !== 'update'), [['status', 'sg-1', 'currently-reading'], ['progress', 'sg-1', 0.4]]);
  assert.equal(items[0].storygraphStatus, 'currently-reading');
});

test('pulls a book marked read on StoryGraph, and never moves a read back', async () => {
  const { shelf, calls } = fixture({ remote: new Map([['sg-1', 'read']]), kindred: { status: 'reading', percent: 0.4 }, synced: { status: 'currently-reading' } });
  await shelf.sync();
  assert.deepEqual(calls.filter(call => call[0] !== 'update'), [['kindred', 1, 'storygraph']]);
});

test('pulls progress that is further along on StoryGraph', async () => {
  const { shelf, calls } = fixture({ remote: new Map([['sg-1', 'currently-reading']]), kindred: { status: 'reading', percent: 0.2 }, synced: { status: 'currently-reading' }, theirProgress: 0.6 });
  await shelf.sync();
  assert.deepEqual(calls.filter(call => call[0] !== 'update'), [['kindred', 0.6, 'storygraph']]);
});

test('leaves both sides alone when they agree', async () => {
  const { shelf, calls } = fixture({ remote: new Map([['sg-1', 'currently-reading']]), kindred: { status: 'reading', percent: 0.5 }, synced: { status: 'currently-reading' }, theirProgress: 0.5 });
  await shelf.sync();
  assert.deepEqual(calls.filter(call => call[0] !== 'update'), []);
});
