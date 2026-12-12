import assert from 'node:assert/strict';
import test from 'node:test';
import * as local from '../src/isbn.js';
// epub-core keeps its own copy of the ISBN helpers; they must match metadata-core.
import * as core from '../../metadata-core/src/index.js';

const SAMPLES = ['0306406152', '0-306-40615-2', '0306406153', '080442957x', '9780306406157',
  '9780306406158', '9790000000001', '9780000000000', '1234567891', 'junk', '', null];

test('epub-core ISBN helpers agree with metadata-core', () => {
  for (const sample of SAMPLES) {
    assert.equal(local.normalizeIsbn(sample), core.normalizeIsbn(sample), String(sample));
    assert.equal(local.isbn10To13(sample), core.isbn10To13(sample), String(sample));
  }
  assert.equal(local.isbn10To13('0306406152'), '9780306406157');
});
