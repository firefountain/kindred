import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanTag, filterFor, pickHit, readTags, toBook, createHardcoverProvider } from '../src/index.js';

test('cleans odd tags', () => {
  assert.equal(cleanTag('- "violence"'), 'violence');
  assert.equal(cleanTag('  Gore '), 'Gore');
});

test('builds a filter: all, any, without, length', () => {
  assert.equal(filterFor({ moods: ['dark'], with: ['Gore', 'zombies'], without: ['Rape'], length: 'short' }),
    'moods:=[`dark`] && (content_warnings:=[`Gore`] || tags:=[`Gore`]) && (content_warnings:=[`zombies`] || tags:=[`zombies`]) && content_warnings:!=[`Rape`] && pages:<300');
  assert.equal(filterFor({ with: ['Gore', 'Fire/Fire injury'], any: true }), '(content_warnings:=[`Gore`,`Fire/Fire injury`] || tags:=[`Gore`,`Fire/Fire injury`])');
  assert.equal(filterFor({ titles: ['A `b` c'] }), 'title:=[`A b c`]');
});

test('reads a search hit', () => {
  const book = toBook({ id: 1, slug: 'x', title: 'X', author_names: ['A B'], moods: ['Dark'], content_warnings: ['- "violence"', 'Gore'], image: { url: 'u' }, users_count: 5 });
  assert.deepEqual([book.url, book.moods, book.warnings, book.coverUrl], ['https://hardcover.app/books/x', ['dark'], ['violence', 'Gore'], 'u']);
});

test('reads cached tags with counts', () => {
  const tags = readTags({ Mood: [{ tag: 'Dark', count: 3 }], 'Content Warning': [{ tag: 'Death', count: 1 }, { tag: 'Gore', count: 4 }] });
  assert.deepEqual(tags.moods, { dark: 3 });
  assert.deepEqual(tags.warnings, [{ name: 'Gore', count: 4 }, { name: 'Death', count: 1 }]);
});

test('picks the right book by title and author', () => {
  const books = [
    { title: 'The Rising', authors: ['Someone Else'], isbns: [], readers: 900 },
    { title: 'The Rising', authors: ['Brian Keene'], isbns: [], readers: 50 },
    { title: 'Rising Sun', authors: ['Brian Keene'], isbns: [], readers: 9000 },
  ];
  assert.equal(pickHit(books, { title: 'The Rising', authors: ['Keene, Brian'] }), books[1]);
  assert.equal(pickHit(books, { title: 'Nothing', authors: ['Brian Keene'] }), null);
});

test('sends the key as a bearer token and reports a refused key', async () => {
  let sent = null;
  const ok = createHardcoverProvider({ token: 'Bearer abc', fetchImpl: async (_url, init) => { sent = init.headers.authorization; return new Response(JSON.stringify({ data: { me: [{ id: 1, username: 'me' }] } })); } });
  assert.deepEqual(await ok.me(), { id: 1, username: 'me' });
  assert.equal(sent, 'Bearer abc');
  const refused = createHardcoverProvider({ token: 'x', fetchImpl: async () => new Response('', { status: 401 }) });
  await assert.rejects(refused.me(), /did not accept the key/);
});

test('a standard name is searched in every spelling', async () => {
  const { filterFor } = await import('../src/index.js');
  const filter = filterFor({ subjects: [['Post-Apocalyptic', 'post apocalyptic'], ['Zombies']], with: [['Gore', 'graphic gore']], without: [['Suicide', 'suicide attempt']] });
  assert.equal(filter, '(genres:=[`Post-Apocalyptic`,`post apocalyptic`] || tags:=[`Post-Apocalyptic`,`post apocalyptic`]) && (genres:=[`Zombies`] || tags:=[`Zombies`]) && (content_warnings:=[`Gore`,`graphic gore`] || tags:=[`Gore`,`graphic gore`]) && content_warnings:!=[`Suicide`,`suicide attempt`]');
});

test('an author is the same whichever way round the name is written', async () => {
  const { sameAuthor } = await import('../src/index.js');
  assert.ok(sameAuthor('Stephenson  Neal', 'Neal Stephenson'));
  assert.ok(sameAuthor('Stephenson, Neal', 'Neal Stephenson'));
  assert.ok(sameAuthor('N. Stephenson', 'Neal Stephenson'));
  assert.ok(sameAuthor('J. R. R. Tolkien', 'J.R.R. Tolkien'));
  assert.ok(!sameAuthor('Stephenson Neal', 'Neal Asher'));
  assert.ok(!sameAuthor('Neal Stephenson', 'Frank Herbert'));
});
