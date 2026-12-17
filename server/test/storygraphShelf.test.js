import assert from 'node:assert/strict';
import test from 'node:test';
import { authorName, collapseSeries, createStoryGraphShelf, lookupQueries, pickEdition, tasteFrom, tasteScore, titleFit } from '../src/storygraphShelf.js';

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

function fixture({ remote = new Map(), kindred = {}, synced = null, theirProgress = null, extra = { storygraphOwned: true }, series = [], onFinished }) {
  const items = [{ id: 'i1', type: 'book', title: 'The Last', authors: ['Hanna Jameson'], storygraphId: 'sg-1', storygraphSynced: synced, ...extra }];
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
    markOwned: async id => calls.push(['owned', id]),
    addUpNext: async id => calls.push(['up-next', id]),
    series: async () => series,
  };
  const shelf = createStoryGraphShelf({ store, reading, provider: () => sg, pause: async () => {}, gapMs: 0, onFinished });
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

test('marks shelf books owned once, and sends Up Next picks as To-Read first', async () => {
  const { shelf, calls, items } = fixture({ extra: { upNext: 5 } });
  await shelf.sync();
  assert.deepEqual(calls.filter(call => call[0] !== 'update'), [['owned', 'sg-1'], ['status', 'sg-1', 'to-read'], ['up-next', 'sg-1']]);
  assert.equal(items[0].storygraphOwned, true);
  assert.equal(items[0].storygraphUpNext, true);
  calls.length = 0;
  await shelf.sync();
  assert.deepEqual(calls.filter(call => call[0] !== 'update'), []);
});

test('a book finished in Kindred asks for stars and makes room for the next one', async () => {
  const finished = [];
  const { shelf, items } = fixture({ kindred: { status: 'finished', percent: 1 }, synced: { status: 'currently-reading' }, remote: new Map([['sg-1', 'currently-reading']]), extra: { storygraphOwned: true }, onFinished: item => finished.push(item.id) });
  await shelf.sync();
  assert.deepEqual(finished, ['i1']);
  assert.equal(items[0].storygraphRatePending, true);
});

test('finds the gaps in a series and the book after your last one', async () => {
  const series = [1, 2, 3, 4].map(index => ({ id: `s${index}`, title: `Book ${index}`, authors: ['A'], series: 'Saga', seriesIndex: index }));
  const { shelf } = fixture({ extra: { storygraphOwned: true, storygraphId: 's3', storygraphSeriesId: '9' }, series });
  const [gap] = await shelf.seriesGaps();
  assert.equal(gap.series, 'Saga');
  assert.deepEqual(gap.have, [3]);
  assert.deepEqual(gap.missing.map(book => book.seriesIndex), [1, 2]);
  assert.equal(gap.next.seriesIndex, 4);
});

test('picks the edition by ISBN, else an ebook', () => {
  const editions = [{ isbn: '9781621050926', pages: 344, format: 'Paperback' }, { isbn: '', pages: 300, format: 'Digital' }];
  assert.equal(pickEdition(editions, { isbn: '978-1-62105-092-6' }).pages, 344);
  assert.equal(pickEdition(editions, { isbn: '' }).pages, 300);
  assert.equal(pickEdition([], {}), null);
});

test('a paused book stays paused until you read it again', async () => {
  const at = Date.now();
  const { shelf, calls } = fixture({ kindred: { status: 'reading', percent: 0.3, lastReadAt: at - 1000 }, synced: { status: 'paused' }, remote: new Map([['sg-1', 'paused']]), extra: { storygraphOwned: true, storygraphHold: { status: 'paused', at } } });
  await shelf.sync();
  assert.deepEqual(calls.filter(call => call[0] === 'status'), []);
  const again = fixture({ kindred: { status: 'reading', percent: 0.4, lastReadAt: at + 1000 }, synced: { status: 'paused' }, remote: new Map([['sg-1', 'paused']]), extra: { storygraphOwned: true, storygraphHold: { status: 'paused', at } } });
  await again.shelf.sync();
  assert.deepEqual(again.calls.filter(call => call[0] === 'status'), [['status', 'sg-1', 'currently-reading']]);
});

test('lists books not opened for a month as stalled', () => {
  const { shelf } = fixture({ kindred: { status: 'reading', percent: 0.2, lastReadAt: Date.now() - 40 * 86_400_000 } });
  assert.equal(shelf.stalled().length, 1);
  const fresh = fixture({ kindred: { status: 'reading', percent: 0.2, lastReadAt: Date.now() - 86_400_000 } });
  assert.equal(fresh.shelf.stalled().length, 0);
});
