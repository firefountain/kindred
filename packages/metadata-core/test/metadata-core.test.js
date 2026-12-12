import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_PROVIDER_PRIORITY,
  normalizeIsbn,
  normalizeLanguage,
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
  assert.equal(normalizeIsbn('0-307-35193-6'), '0307351936');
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
