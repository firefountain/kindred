import assert from 'node:assert/strict';
import test from 'node:test';
import { createRecommender, rankSimilar, topics } from '../src/recommend.js';

const doc = (title, author, subject, extra = {}) => ({ key: `/works/${title}`, title, author_name: [author], author_key: [`key ${author}`], subject, ratings_average: 4, ratings_count: 50, ...extra });
const SF = 'Fiction, science fiction, general';

test('topics drop headings that say nothing', () => {
  assert.deepEqual([...topics(['Fiction, science fiction, hard science fiction', 'Zombies--Fiction', 'Hackers (fiction)', 'nyt:hardcover=2021-05-23', 'New York Times bestseller', 'Guerras imaginarias', 'Fiction'])],
    ['science fiction', 'hard science fiction', 'zombies', 'hackers']);
});

test('a rare shared topic beats a common one; other genres, textbooks and children\'s books are out', () => {
  const ranked = rankSimilar([SF, 'Hackers'], [
    doc('Space', 'A', [SF]), doc('Space 2', 'B', [SF]), doc('Snow Crash', 'C', [SF, 'Hackers']),
    doc('Hacking for Work', 'D', ['Hackers']), doc('Love Hack', 'E', ['Fiction, romance, general', 'Hackers']), doc('Kid Hacker', 'F', [SF, 'Hackers', 'Juvenile fiction']),
  ]);
  assert.deepEqual(ranked.map(entry => entry.doc.title), ['Snow Crash', 'Space', 'Space 2']);
  assert.equal(ranked[0].shared[0], 'hackers');
});

test('puts the next book first, leaves out owned books and bundles, and remembers the answer', async () => {
  const gibson = (title, position, extra = {}) => doc(title, 'William Gibson', [SF, 'Hackers'], { series_key: ['S1'], series_name: ['Sprawl'], series_position: [String(position)], ...extra });
  const series = [gibson('Mona Lisa Overdrive', 3), gibson('Neuromancer', 1), gibson('Count Zero', 2), gibson('Prequel', 0.5)];
  let calls = 0;
  const recommend = createRecommender({ spacingMs: 0, fetch: async url => {
    calls += 1;
    const q = url.searchParams.get('q');
    const docs = q.startsWith('title:') ? [series[1]] : q.startsWith('series_key') ? series
      : q.startsWith('author_key') ? [...series, doc('Idoru', 'William Gibson', []), doc('Sprawl Boxed Set', 'William Gibson', []), doc('Anthology', 'Someone Else', [])]
        : [doc('Snow Crash', 'Neal Stephenson', [SF, 'Hackers']), doc('Another', 'Neal Stephenson', [SF, 'Hackers']), doc('Owned One', 'Pat Cadigan', [SF, 'Hackers'])];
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
