import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_PROVIDER_PRIORITY,
  isbn10To13,
  normalizeIsbn,
  normalizeLanguage,
  toIsbn13,
  normalizeMetadata,
} from '../src/index.js';

test('normalizes canonical metadata', () => {
  const result = normalizeMetadata({
    title: '  World   War Z ',
    authors: [' Max Brooks ', 'Max Brooks'],
    isbn: '978-0-307-35193-7',
    language: 'EN_us',
    tags: [' Horror ', 'Horror', 'Zombies'],
    seriesIndex: '2',
  });

  assert.equal(result.title, 'World War Z');
  assert.deepEqual(result.authors, ['Max Brooks']);
  assert.equal(result.isbn, '9780307351937');
  assert.equal(result.language, 'en-us');
  assert.deepEqual(result.tags, ['Horror', 'Zombies']);
  assert.equal(result.seriesIndex, 2);
});

test('normalizeIsbn accepts valid ISBN-10/13 and rejects junk', () => {
  assert.equal(normalizeIsbn('0-307-35193-9'), '0307351939');
  assert.equal(normalizeIsbn('978 0 307 35193 7'), '9780307351937');
  assert.equal(normalizeIsbn('not-an-isbn'), '');
  assert.equal(normalizeIsbn('12345'), '');
});

test('normalizeLanguage lowercases and normalizes separators', () => {
  assert.equal(normalizeLanguage('EN_US'), 'en-us');
  assert.equal(normalizeLanguage('  Fr  '), 'fr');
});

test('provider priority table is ordered manual > embedded > providers', () => {
  assert.ok(DEFAULT_PROVIDER_PRIORITY.manual > DEFAULT_PROVIDER_PRIORITY.embedded);
  assert.ok(DEFAULT_PROVIDER_PRIORITY.embedded > DEFAULT_PROVIDER_PRIORITY.openLibrary);
  assert.ok(DEFAULT_PROVIDER_PRIORITY.openLibrary > DEFAULT_PROVIDER_PRIORITY.unknown);
});

test('normalizeIsbn validates ISBN-10 (mod 11) and ISBN-13 (mod 10) checksums', () => {
  assert.equal(normalizeIsbn('0306406152'), '0306406152');
  assert.equal(normalizeIsbn('0306406153'), '', 'bad ISBN-10 check digit');
  assert.equal(normalizeIsbn('080442957x'), '080442957X', 'lowercase x is uppercased');
  assert.equal(normalizeIsbn('9780306406157'), '9780306406157');
  assert.equal(normalizeIsbn('9780306406158'), '', 'bad ISBN-13 check digit');
  assert.equal(normalizeIsbn('1234567891'), '');
  assert.equal(normalizeIsbn('9780000000000'), '');
  assert.equal(normalizeIsbn('9790000000001'), '9790000000001');
});

test('isbn10To13 / toIsbn13 convert ISBN-10 to ISBN-13', () => {
  assert.equal(isbn10To13('0-306-40615-2'), '9780306406157');
  assert.equal(isbn10To13('080442957X'), '9780804429573');
  assert.equal(isbn10To13('0306406153'), '');
  assert.equal(isbn10To13('9780306406157'), '');
  assert.equal(toIsbn13('0306406152'), '9780306406157');
  assert.equal(toIsbn13('978-0-306-40615-7'), '9780306406157');
  assert.equal(toIsbn13('junk'), '');
});

test('cleanLookupTitle finds the title in file names and messy stored titles', async () => {
  const { cleanLookupTitle: clean } = await import('../src/index.js');
  assert.equal(clean('The Lantern-Lit City (The Sovereigns of the Dead Book 1) B087BL8LYB.kfx'), 'The Lantern-Lit City');
  assert.equal(clean('tmp The Lantern-Lit City (The Sovereigns of the Dead Book 1)'), 'The Lantern-Lit City');
  assert.equal(clean('World War Z 7E23DC85A816480AAE454D6CBC1B5FF9'), 'World War Z');
  assert.equal(clean('Weir, Andy - Project Hail Mary: A Novel', ['Andy Weir']), 'Project Hail Mary');
  assert.equal(clean('Hannibal - Rising', ['Thomas Harris']), 'Hannibal - Rising');
  assert.equal(clean('Dracula', ['Dracula']), 'Dracula');
});

test('cleanTags drops catalogue housekeeping and shortens shelf headings', async () => {
  const { cleanTags } = await import('../src/index.js');
  assert.deepEqual(cleanTags([
    'nyt:trade_fiction_paperback=2011-08-20', 'collectionID:swOTa', 'Reading Level-Grade 7', 'Open Library Staff Picks',
    'Fiction, science fiction, general', 'Science fiction', 'Fiction / Fantasy / Epic', 'Mandella, william (fictitious character), fiction', 'Fiction', 'Hackers', 'to-read',
  ]), ['Science fiction', 'Fantasy', 'Fiction', 'Hackers', 'To-read']);
});
