import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { themesIn } from '../src/themes.js';
import { combine, createLibraryRecommender, createRecommender, rankSimilar, topics } from '../src/recommend.js';

const doc = (title, author, subject, extra = {}) => ({ key: `/works/${title}`, title, author_name: [author], author_key: [`key ${author}`], subject, ratings_average: 4, ratings_count: 50, ...extra });
const SF = 'Fiction, science fiction, general';

test('topics drop headings that say nothing', () => {
  assert.deepEqual([...topics(['Fiction, science fiction, hard science fiction', 'Zombies--Fiction', 'Hackers (fiction)', 'nyt:hardcover=2021-05-23', 'New York Times bestseller', 'Guerras imaginarias', 'Fiction'])],
    ['science fiction', 'hard science fiction', 'zombies', 'hackers']);
});

test('only books sharing a telling topic count, when there is one; other genres, textbooks and children\'s books are out', () => {
  const ranked = rankSimilar([SF, 'Hackers'], [
    doc('Space', 'A', [SF]), doc('Space 2', 'B', [SF]), doc('Snow Crash', 'C', [SF, 'Hackers']),
    doc('Hacking for Work', 'D', ['Hackers']), doc('Love Hack', 'E', ['Fiction, romance, general', 'Hackers']), doc('Kid Hacker', 'F', [SF, 'Hackers', 'Juvenile fiction']),
  ]);
  assert.deepEqual(ranked.map(entry => entry.doc.title), ['Snow Crash']);
  assert.deepEqual(rankSimilar([SF], [doc('Space', 'A', [SF])]).map(entry => entry.doc.title), ['Space']);
  assert.equal(ranked[0].shared[0], 'cyberpunk'); // the theme hackers belong to
});

test('a description says what thin tags do not', async () => {
  const description = 'A father crosses a post-apocalyptic zombie landscape to find his son.';
  assert.deepEqual([...themesIn(description)], [['zombies', 1], ['post-apocalyptic', 1]]);
  assert.equal(themesIn(`${'A con artist and his band of thieves. '.repeat(8)} Built by aliens.`).get('first contact'), 0.5);

  const HORROR = 'Fiction, horror';
  const ranked = rankSimilar(['Horror'], [
    doc('Any horror', 'A', [HORROR]), doc('Feed', 'B', [HORROR, 'Zombies']), doc('Both', 'C', [HORROR, 'Zombies', 'End of the world']), doc('Drawn', 'D', [HORROR, 'Zombies', 'Comic books, strips']),
  ], themesIn(description));
  assert.deepEqual(ranked.map(entry => entry.doc.title), ['Both', 'Feed']);
  assert.deepEqual(ranked[0].shared.slice(0, 2).sort(), ['post-apocalyptic', 'zombies']);

  const asked = [];
  const recommend = createRecommender({ spacingMs: 0, fetch: async url => { asked.push(url.searchParams.get('q') || ''); return { ok: true, json: async () => ({ docs: [] }) }; } });
  await recommend({ title: 'The Rising', authors: ['Brian Keene'], tags: ['Horror'], description });
  assert.ok(asked.some(q => q.includes('subject:"zombies"') && q.includes('subject:"end of the world"')));
});

test('a passing mention is not a reason, and non-fiction gets non-fiction', () => {
  const thieves = rankSimilar(['Fiction, fantasy, general', 'Swindlers and swindling'], [
    doc('Heist', 'A', ['Fantasy fiction', 'Thieves']), doc('Contact', 'B', ['Fantasy fiction', 'Human-alien encounters']),
  ], new Map([['first contact', 0.5]]));
  assert.deepEqual(thieves.map(entry => entry.doc.title), ['Heist']);
  const ai = rankSimilar(['Science', 'nyt:nonfiction=2024-04-21', 'Artificial intelligence'], [doc('Guide', 'A', ['Artificial intelligence']), doc('Novel', 'B', [SF, 'Artificial intelligence'])]);
  assert.deepEqual(ai.map(entry => entry.doc.title), ['Guide']);
});

test('puts the next book first, leaves out owned books and bundles, and remembers the answer', async () => {
  const gibson = (title, position, extra = {}) => doc(title, 'William Gibson', [SF, 'Hackers'], { series_key: ['S1'], series_name: ['Sprawl'], series_position: [String(position)], ...extra });
  const series = [gibson('Mona Lisa Overdrive', 3), gibson('Neuromancer', 1), gibson('Count Zero', 2), gibson('Prequel', 0.5)];
  let calls = 0;
  const recommend = createRecommender({ spacingMs: 0, fetch: async url => {
    calls += 1;
    const q = url.searchParams.get('q') || ''; // empty when asking for the description
    const docs = q.startsWith('title:') ? [series[1]] : q.startsWith('series_key') ? series
      : q.startsWith('author_key') ? [...series, doc('Idoru', 'William Gibson', []), doc('Sprawl Boxed Set', 'William Gibson', []), doc('Anthology', 'Someone Else', [])]
        : [doc('Book Five', 'James Corey', [SF, 'Hackers'], { series_key: ['S2'], series_position: ['5'] }), doc('Snow Crash', 'Neal Stephenson', [SF, 'Hackers']), doc('Another', 'Neal Stephenson', [SF, 'Hackers']), doc('Owned One', 'Pat Cadigan', [SF, 'Hackers'])];
    return { ok: true, json: async () => ({ docs }) };
  } });
  const book = { title: 'Neuromancer', authors: ['Gibson, William'] };
  const found = await recommend(book, [{ title: 'Owned One', authors: ['Cadigan, Pat'] }]);
  const titles = part => found[part].books.map(entry => entry.title);
  assert.deepEqual(titles('series'), ['Count Zero', 'Mona Lisa Overdrive', 'Prequel']);
  assert.equal(found.series.books[0].why, 'Book 2');
  assert.deepEqual(titles('author'), ['Idoru']);
  assert.deepEqual(titles('similar'), ['Snow Crash']); // one per writer

  const asked = calls;
  const later = await recommend(book, [{ title: 'Count Zero', authors: ['William Gibson'] }]);
  assert.equal(calls, asked);
  assert.equal(later.series.books[0].title, 'Mona Lisa Overdrive');
});

test('a failed lookup is reported and not remembered', async () => {
  let ok = false;
  const recommend = createRecommender({ spacingMs: 0, fetch: async () => ({ ok, status: 500, json: async () => ({ docs: [] }) }) });
  await assert.rejects(recommend({ title: 'X', authors: ['Y'] }), /did not answer/);
  ok = true;
  assert.deepEqual((await recommend({ title: 'X', authors: ['Y'] })).similar.books, []);
});

const book = (title, author, why = '') => ({ id: title, title, authors: [author], why });
const result = (title, author, { series = [], byAuthor = [], similar = [], genre = '', found = true } = {}) => ({
  title, authors: [author], found, series: { name: series.length ? 'Saga' : '', books: series }, author: { name: author, books: byAuthor }, similar: { genre, books: similar },
});

test('combining: agreement wins, nothing repeats, unmatched books do not count', () => {
  const { series, authors, similar } = combine([
    result('One', 'Ann Lee', { series: [book('Two', 'Ann Lee', 'Book 2')], byAuthor: [book('Two', 'Ann Lee'), book('Solo', 'Ann Lee')], similar: [book('Alone', 'X Ray'), book('Shared', 'Y Zed'), book('By an owner', 'Bo Kay')] }),
    result('Other', 'Bo Kay', { similar: [book('Shared', 'Y Zed'), book('Also Y', 'Y Zed')] }),
    result('Mystery file', 'Nobody', { similar: [book('Noise', 'N N')], found: false }),
  ]);
  assert.deepEqual(series.map(entry => [entry.title, entry.why]), [['Two', 'Saga, Book 2']]);
  assert.deepEqual(authors.map(entry => entry.title), ['Solo']);
  assert.deepEqual(similar.map(entry => entry.title), ['Shared', 'Alone']);
  assert.deepEqual(similar[0].because, ['One', 'Other']);
});

test('a library is looked up in the background and survives a restart', async t => {
  const cacheFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-rec-')), 'recommendations.json');
  t.after(() => fs.rmSync(path.dirname(cacheFile), { recursive: true, force: true }));
  let calls = 0;
  const options = { cacheFile, spacingMs: 0, fetch: async url => { calls += 1; return { ok: true, json: async () => ({ docs: url.searchParams.get('q')?.startsWith('title:') ? [doc('Neuromancer', 'William Gibson', [SF, 'Hackers'])] : [doc('Snow Crash', 'Neal Stephenson', [SF, 'Hackers'])] }) }; } };
  const owned = [{ type: 'book', title: 'Neuromancer', authors: ['William Gibson'] }, { type: 'periodical', title: 'News' }];

  const forYou = createLibraryRecommender(createRecommender(options));
  assert.deepEqual((({ running, done, total }) => ({ running, done, total }))(await forYou(owned)), { running: false, done: 0, total: 1 });
  assert.equal((await forYou(owned, { start: true })).running, true);
  while ((await forYou(owned)).running) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual((await forYou(owned)).similar.map(entry => entry.title), ['Snow Crash']);

  const before = calls;
  const restarted = await createLibraryRecommender(createRecommender(options))(owned, { start: true });
  assert.equal(restarted.done, 1);
  assert.equal(calls, before);
});
