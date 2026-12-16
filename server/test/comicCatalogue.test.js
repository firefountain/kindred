import assert from 'node:assert/strict';
import test from 'node:test';
import { createComicCatalogue, parseComicName } from '../src/comicCatalogue.js';

const apple = (trackName, artistName, year = 2020) => ({ trackName, artistName, releaseDate: `${year}-01-01`, genres: ['Comics & Graphic Novels', 'Books'], artworkUrl100: `https://a.example/${trackName.replaceAll(' ', '_')}/100x100bb.jpg`, description: 'About it.' });
const on = () => [{ id: 'appleBooks', enabled: true }, { id: 'openLibrary', enabled: false }];
const catalogue = results => createComicCatalogue({ sources: on, fetchImpl: async () => ({ ok: true, json: async () => ({ results }) }) });

test('series, number, author and year are read from a file name', () => {
  const read = name => { const { series, number, author, year, volume } = parseComicName(name); return [series, number, author, year, volume]; };
  assert.deepEqual(read('Herriman, George - 1990 - Krazy Kat T03 (Les Rêveurs).cbz'), ['Krazy Kat', 3, 'George Herriman', null, false]);
  assert.deepEqual(read('Akira. Vol. 2 (2001) [Digital].cbr'), ['Akira', 2, '', 2001, true]);
  assert.deepEqual(read('The Sandman #47 - Brief Lives 7'), ['The Sandman', 47, '', null, false]);
  assert.deepEqual(read('Little Nemo in Slumberland 1911.cbz'), ['Little Nemo in Slumberland', null, '', 1911, false]);
  assert.deepEqual(read('Blade Runner 2049'), ['Blade Runner 2049', null, '', null, false]);
});

test('a volume gets its own cover, an issue only the author', async () => {
  const { fill } = catalogue([apple('Akira Volume 1', 'Katsuhiro Otomo'), apple('Akira Volume 2', 'Katsuhiro Otomo')]);
  const [volume, issue, book] = await fill('akira', [{ title: 'Akira v02 (2010)', format: 'cbz' }, { title: 'Akira 002', format: 'cbr' }, { title: 'Akira v02', format: 'epub' }]);
  assert.deepEqual([volume.authors, volume.coverUrl], [['Katsuhiro Otomo'], 'https://a.example/Akira_Volume_2/900x1350bb.jpg']);
  assert.deepEqual([issue.authors, issue.coverUrl], [['Katsuhiro Otomo'], '']);
  assert.equal(book.authors, undefined, 'books are left as they came');
});

test('two works with one name are not mixed up', async () => {
  const { describe } = catalogue([apple('Little Nemo', 'Frank Pe', 2020), apple('Little Nemo', 'Winsor McCay', 1997)]);
  assert.deepEqual((await describe('Little Nemo (1906).cbz')).authors, []);
  const known = await describe('Little Nemo (1906).cbz', ['McCay, Winsor']);
  assert.deepEqual([known.authors, known.coverUrl], [['McCay, Winsor'], ''], 'the 1997 cover is another edition');
});

test('the author goes first in a long list of credits', async () => {
  const { describe } = catalogue([apple('Crossed Vol 1', 'Garth Ennis & Jacen Burrows'), apple('Crossed Vol 2', 'David Lapham & Garth Ennis')]);
  assert.deepEqual((await describe('Crossed 01', ['Ariana Osborne', 'Garth Ennis', 'Jacen Burrows'])).authors, ['Garth Ennis', 'Ariana Osborne', 'Jacen Burrows']);
});
