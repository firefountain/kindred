import test from 'node:test';
import assert from 'node:assert/strict';
import { createMoreSources } from '../src/moreSources.js';

function fixture({ keys = { hardcover: 'k', doesTheDogDie: 'd' }, hcBusy = false } = {}) {
  const libraries = {
    lib_local: { id: 'lib_local', items: [{ id: 'a', title: 'The Rising', authors: ['Brian Keene'] }, { id: 'b', title: 'Nothing Here', authors: ['X'] }] },
    kindle: { id: 'kindle', items: [{ id: 'c', title: 'The Rising', authors: ['Keene, Brian'] }] },
  };
  const updates = [];
  const store = {
    read: () => ({ libraries }),
    updateItem: (libraryId, itemId, patch) => {
      updates.push([libraryId, itemId, patch]);
      Object.assign(libraries[libraryId].items.find(item => item.id === itemId), patch);
    },
  };
  const calls = { hc: 0, ddd: 0 };
  const sources = createMoreSources({
    store, keyFor: id => keys[id] || '', pause: async () => {}, now: () => 1000,
    makeHardcover: () => ({
      find: async ({ title }) => { calls.hc += 1; if (hcBusy) throw Object.assign(new Error('slow'), { code: 'busy' }); return title === 'The Rising' ? { id: '1', url: 'u' } : null; },
      tags: async () => ({ moods: { dark: 3 }, warnings: [{ name: 'Gore', count: 2 }], genres: [], tags: [] }),
    }),
    makeDdd: () => ({
      find: async ({ title }) => { calls.ddd += 1; return title === 'The Rising' ? { id: '9', url: 'd' } : null; },
      answers: async () => ({ yes: [{ name: 'A dog dies', yes: 2, no: 0 }], no: [] }),
    }),
  });
  return { sources, updates, libraries, calls };
}

test('fills both sources once per book and copies to every copy', async () => {
  const { sources, libraries, calls } = fixture();
  const state = await sources.fill();
  assert.equal(calls.hc, 2); // The Rising (both copies) and Nothing Here
  assert.equal(calls.ddd, 2);
  assert.equal(state.foundHardcover, 1);
  assert.equal(state.foundDdd, 1);
  const kindleCopy = libraries.kindle.items[0];
  assert.deepEqual(kindleCopy.hardcover.warnings, [{ name: 'Gore', count: 2 }]);
  assert.deepEqual(kindleCopy.ddd.yes.map(entry => entry.name), ['A dog dies']);
  assert.equal(libraries.lib_local.items[1].hardcover, null);
  // Nothing is due straight after.
  await sources.fill();
  assert.equal(calls.hc, 2);
});

test('a source that asks to slow down rests while the other goes on', async () => {
  const { sources, calls, libraries } = fixture({ hcBusy: true });
  const state = await sources.fill();
  assert.equal(calls.hc, 1);
  assert.equal(calls.ddd, 2);
  assert.match(state.error, /Hardcover asked Kindred to slow down/);
  assert.equal(libraries.lib_local.items[0].hardcoverCheckedAt, undefined);
});

test('does nothing without keys', async () => {
  const { sources, calls } = fixture({ keys: {} });
  await sources.fill();
  assert.deepEqual(calls, { hc: 0, ddd: 0 });
});

import { profileFrom, rankBooks, subjectsOf } from '../src/moreSources.js';

test('subjects leave out vague ones and broad ones count less', () => {
  assert.deepEqual(subjectsOf({ genres: [{ name: 'Fiction' }, { name: 'Post-Apocalyptic' }], tags: ['Zombies'] }), ['post apocalyptic', 'zombies']);
  const profile = profileFrom([
    { id: 'a', hardcover: { genres: [{ name: 'Science Fiction' }, { name: 'Zombies' }], moods: { dark: 9 } } },
    { id: 'b', hardcover: { genres: [{ name: 'Science Fiction' }, { name: 'Horror' }], moods: { dark: 4, tense: 6 } } },
  ], { active: new Set(['a']) });
  assert.ok(profile.subjects.get('zombies') > profile.subjects.get('science fiction'));
  assert.deepEqual([...profile.moods.keys()].slice(0, 2), ['dark', 'tense']);
});

test('ranks by fit, drops bundles, marks owned, says why', () => {
  const profile = { subjects: new Map([['zombies', 2], ['horror', 1]]), moods: new Map([['dark', 2]]) };
  const book = (id, extra) => ({ id, title: id, authors: [`${id} Author`], genres: [], tags: [], moods: [], warnings: [], readers: 100, rating: 3.8, ratingsCount: 20, ...extra });
  const ranked = rankBooks([
    book('Popular Thing', { readers: 50000, genres: ['Romance'] }),
    book('Zombie Book', { genres: ['Zombies', 'Horror'], moods: ['dark'] }),
    book('Zombies: The Complete Series Boxset', { genres: ['Zombies'] }),
    book('Mine', { genres: ['Horror'] }),
  ], profile, { have: new Set(['mine|author']) });
  assert.deepEqual(ranked.map(entry => entry.title), ['Zombie Book', 'Mine', 'Popular Thing']);
  assert.equal(ranked[0].why, 'dark · Zombies, Horror · 100 readers, 3.8 stars');
  assert.equal(ranked.find(entry => entry.title === 'Mine').owned, true);
  assert.equal(rankBooks(ranked, profile, { sort: 'popular' })[0].title, 'Popular Thing');
});

function syncFixture({ items, remote = [], records = {} }) {
  const libraries = { lib_local: { id: 'lib_local', kind: 'local', items } };
  const store = {
    read: () => ({ libraries }),
    updateItem: (libraryId, itemId, patch) => Object.assign(libraries[libraryId].items.find(item => item.id === itemId), patch),
  };
  const sent = [];
  const pulled = [];
  const reading = {
    view: () => ({ books: Object.entries(records).map(([id, record]) => ({ itemIds: [id], ...record })) }),
    setPercent: (item, _library, percent, by) => pulled.push([item.id, percent, by]),
  };
  const hc = {
    library: async () => remote,
    setStatus: async (bookId, status, userBook) => { sent.push(['status', bookId, status, userBook]); return userBook || 77; },
    readOf: async () => 5,
    setProgress: async (userBook, percent, options) => { sent.push(['progress', userBook, percent, Boolean(options.finished)]); return options.readId || 6; },
    setRating: async (userBook, rating) => sent.push(['rating', userBook, rating]),
  };
  const sources = createMoreSources({ store, reading, keyFor: id => (id === 'hardcover' ? 'k' : ''), pause: async () => {}, now: () => 1000, makeHardcover: () => hc });
  return { sources, sent, pulled, libraries };
}

test('sync sends reading status, progress and stars to Hardcover', async () => {
  const { sources, sent, libraries } = syncFixture({
    items: [
      { id: 'a', title: 'The Rising', hardcover: { id: '1' } },
      { id: 'b', title: 'Midwife', hardcover: { id: '2' }, storygraphStatus: 'read', storygraphRating: 4.5 },
      { id: 'c', title: 'Untouched', hardcover: { id: '3' } },
    ],
    records: { a: { status: 'reading', percent: 0.2 }, b: { status: 'finished', percent: 1 } },
  });
  const state = await sources.sync();
  assert.deepEqual(sent, [
    ['status', '1', 'currently-reading', null], ['progress', 77, 0.2, false],
    ['status', '2', 'read', null], ['progress', 77, 1, true], ['rating', 77, 4.5],
  ]);
  assert.equal(state.pushed, 4);
  assert.equal(libraries.lib_local.items[0].hardcoverSynced.status, 'currently-reading');
  assert.equal(libraries.lib_local.items[2].hardcoverStatus, null);
  // Taken off Hardcover there since: left off, not added back.
  sent.length = 0;
  await sources.sync();
  assert.deepEqual(sent, []);
});

test('sync takes finishes, pauses and progress from Hardcover', async () => {
  const { sources, sent, pulled, libraries } = syncFixture({
    items: [
      { id: 'a', title: 'Done there', hardcover: { id: '1' }, hardcoverSynced: { status: 'currently-reading' } },
      { id: 'b', title: 'Paused there', hardcover: { id: '2' }, hardcoverSynced: { status: 'currently-reading' } },
      { id: 'c', title: 'Further there', hardcover: { id: '3' }, hardcoverSynced: { status: 'currently-reading' } },
    ],
    remote: [
      { id: 11, bookId: '1', status: 'read', percent: 1 },
      { id: 12, bookId: '2', status: 'paused', percent: 0.3 },
      { id: 13, bookId: '3', status: 'currently-reading', percent: 0.6, readId: 9 },
    ],
    records: { a: { status: 'reading', percent: 0.5 }, b: { status: 'reading', percent: 0.3, lastReadAt: 1 }, c: { status: 'reading', percent: 0.4 } },
  });
  const state = await sources.sync();
  assert.deepEqual(sent, []);
  assert.deepEqual(pulled, [['a', 1, 'hardcover'], ['c', 0.6, 'hardcover']]);
  assert.equal(libraries.lib_local.items[1].storygraphHold.status, 'paused');
  assert.equal(state.pulled, 3);
});

test('a search in plain words finds books by their tags and by their own description', async () => {
  const book = (id, extra) => ({ id, title: ['Ash', 'Dust', 'Ember'][id - 1], authors: ['A'], genres: [], tags: [], warnings: [], moods: [], readers: 100, description: '', ...extra });
  const asked = [];
  const libraries = { lib_local: { id: 'lib_local', items: [] } };
  const sources = createMoreSources({
    store: { read: () => ({ libraries }), updateItem: () => {} }, keyFor: id => (id === 'hardcover' ? 'k' : ''), pause: async () => {}, now: () => 1000,
    searchOpenLibrary: async () => [{ id: 'ol:1', title: 'Cinder', authors: ['B'], subjects: ['Post-apocalyptic fiction'], genres: [], tags: [], warnings: [], moods: [] }],
    makeHardcover: () => ({
      match: async wanted => wanted.map(() => ({ id: '9', title: 'Cinder', authors: ['B'], genres: [], tags: [], warnings: ['Sexual content'], moods: [], description: '' })),
      discover: async options => {
        asked.push(options);
        if (options.described) return { books: [book('2', { warnings: ['Sexual content'], description: 'After the apocalypse, survivors roam the wasteland.' }), book('3', { warnings: ['Sexual content'], description: 'An apocalypse of the heart: a love story.' })], found: 2 };
        return { books: [book('1', { genres: ['Post-Apocalyptic'], warnings: ['Sexual content'] })], found: 1 };
      },
    }),
  });
  const answer = await sources.ask('end of world book with sexual themes');
  assert.deepEqual(answer.parsed.about, ['Post-Apocalyptic']);
  assert.ok(asked[0].subjects[0].includes('post apocalyptic'));
  assert.ok(asked.some(options => options.described === 'apocalypse'));
  // Book 3 only says "apocalypse" in passing: the description check keeps it out unless nothing better turns up.
  assert.deepEqual(answer.books.map(entry => entry.id).sort(), ['1', '2', '3', '9'].filter(id => id !== '3' || answer.loosened));
  // Open Library found it; its Hardcover copy said what is in it.
  assert.deepEqual(answer.books.find(entry => entry.id === '9').sources, ['Open Library']);
  assert.equal(answer.books.find(entry => entry.id === '2').byDescription, true);
  assert.equal(answer.books[0].description, undefined);
});

test('Talpa books are found on Hardcover by ISBN, kept unless ruled out, and lead when the tags agree', async () => {
  const hcBook = (id, extra) => ({ id, title: extra.title, authors: ['A'], genres: [], tags: [], warnings: [], moods: [], readers: 50, description: '', isbns: [], ...extra });
  const libraries = { lib_local: { id: 'lib_local', items: [] } };
  const sources = createMoreSources({
    store: { read: () => ({ libraries }), updateItem: () => {} }, keyFor: id => ({ hardcover: 'k', libraryThing: 't' }[id] || ''), pause: async () => {}, now: () => 1000,
    searchOpenLibrary: async () => [],
    makeLibraryThing: () => ({ talpa: async () => ({ remaining: 41, warning: '', works: [
      { workId: '1', rank: 1, title: 'Midwife', isbns: ['111'] },
      { workId: '2', rank: 2, title: 'Children of Men', isbns: ['222'] },
      { workId: '3', rank: 3, title: 'Gory One', isbns: ['333'] },
    ] }) }),
    makeHardcover: () => ({
      discover: async () => ({ books: [hcBook('9', { title: 'Tagged', genres: ['Post-Apocalyptic'] })], found: 1 }),
      byIsbns: async () => [
        hcBook('1', { title: 'Midwife', isbns: ['111'], genres: ['Post-Apocalyptic'] }),
        hcBook('2', { title: 'Children of Men', isbns: ['222'], genres: ['Dystopian'] }),
        hcBook('3', { title: 'Gory One', isbns: ['333'], genres: ['Post-Apocalyptic'], warnings: ['Gore'] }),
      ],
    }),
  });
  const answer = await sources.ask('post-apocalyptic, no gore');
  const ids = answer.books.map(book => book.id);
  assert.equal(ids[0], '1'); // Talpa and the tags agree
  assert.ok(ids.includes('2')); // Talpa alone, nothing ruled out
  assert.ok(!ids.includes('3')); // has gore
  assert.deepEqual(answer.books[0].sources, ['LibraryThing']);
  assert.equal(answer.talpa.remaining, 41);
});

test('a translation is found by its ISBN on Hardcover, then by the original title on DoesTheDogDie, and owns the original in searches', async () => {
  const libraries = { lib_local: { id: 'lib_local', items: [{ id: 'w', title: 'Der Wüstenplanet', authors: ['Herbert  Frank'], isbn: '9783453317178', language: 'de' }] } };
  const asked = [];
  const sources = createMoreSources({
    store: { read: () => ({ libraries }), updateItem: (_, id, patch) => Object.assign(libraries.lib_local.items[0], patch) },
    keyFor: id => ({ hardcover: 'k', doesTheDogDie: 'd' }[id] || ''), pause: async () => {}, now: () => 1000,
    makeHardcover: () => ({
      find: async ({ isbn }) => (isbn === '9783453317178' ? { id: '312460', url: 'u', title: 'Dune', authors: ['Frank Herbert'], readers: 18000 } : null),
      tags: async () => ({ moods: [], warnings: [], genres: [], tags: [] }),
      discover: async () => ({ books: [{ id: '312460', title: 'Dune', authors: ['Frank Herbert'], genres: ['Science Fiction'], tags: [], warnings: [], moods: [], readers: 18000 }], found: 1 }),
    }),
    makeDdd: () => ({
      find: async ({ title }) => { asked.push(title); return title === 'Dune' ? { id: '9', url: 'd' } : null; },
      answers: async () => ({ yes: [], no: [] }),
    }),
  });
  await sources.fill();
  const item = libraries.lib_local.items[0];
  assert.equal(item.hardcover.title, 'Dune');
  assert.equal(item.ddd.id, '9');
  assert.deepEqual(asked, ['Dune']);
  const { books } = await sources.discover({ subjects: ['Science Fiction'] });
  assert.equal(books[0].owned, true);
});
