import assert from 'node:assert/strict';
import test from 'node:test';
import {
  matchScore,
  metadataCandidates,
  rankCoverCandidates,
  resolveMetadata,
  selectBestPerProvider,
} from '../src/index.js';

test('turns provider records into field candidates', () => {
  const candidates = metadataCandidates({
    id: 'open-library-1',
    providerId: 'openLibrary',
    confidence: 0.9,
    metadata: {
      title: 'World War Z',
      authors: ['Max Brooks'],
      isbn: '9780307351937',
    },
  });

  assert.deepEqual(
    candidates.map(candidate => candidate.field),
    ['title', 'isbn', 'authors', 'identifiers.isbn'],
  );
  assert.equal(candidates[0].source, 'openLibrary');
});

test('protects manual values from providers', () => {
  const result = resolveMetadata([
    {
      source: 'manual',
      confidence: 1,
      metadata: {
        title: 'World War Z: An Oral History',
      },
    },
    {
      providerId: 'openLibrary',
      confidence: 1,
      metadata: {
        title: 'World War Z',
      },
    },
  ]);

  assert.equal(result.metadata.title, 'World War Z: An Oral History');
  assert.equal(result.provenance.title.source, 'manual');
  assert.equal(result.decisions[0].reason, 'manual-value-protected');
});

test('uses weighted confidence for scalar fields', () => {
  const result = resolveMetadata([
    {
      source: 'filename',
      confidence: 1,
      metadata: {
        title: 'world_war_z_final',
      },
    },
    {
      providerId: 'openLibrary',
      confidence: 0.7,
      metadata: {
        title: 'World War Z',
      },
    },
  ]);

  assert.equal(result.metadata.title, 'World War Z');
  assert.equal(result.provenance.title.source, 'openLibrary');
});

test('merges tags and collections without duplicates', () => {
  const result = resolveMetadata([
    {
      providerId: 'openLibrary',
      confidence: 0.8,
      metadata: {
        tags: ['Horror', 'Zombies'],
        collections: ['Unread'],
      },
    },
    {
      providerId: 'googleBooks',
      confidence: 0.9,
      metadata: {
        tags: ['Zombies', 'Post-apocalyptic'],
        collections: ['Unread', 'Fiction'],
      },
    },
  ]);

  assert.deepEqual(result.metadata.tags, [
    'Horror',
    'Zombies',
    'Post-apocalyptic',
  ]);
  assert.deepEqual(result.metadata.collections, [
    'Unread',
    'Fiction',
  ]);
  assert.equal(result.provenance.tags.source, 'merged');
});

test('reports identifier conflicts instead of hiding them', () => {
  const result = resolveMetadata([
    {
      providerId: 'openLibrary',
      confidence: 0.9,
      metadata: {
        identifiers: {
          goodreads: '123',
        },
      },
    },
    {
      providerId: 'googleBooks',
      confidence: 0.8,
      metadata: {
        identifiers: {
          goodreads: '456',
        },
      },
    },
  ]);

  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].field, 'identifiers.goodreads');
});

test('ranks higher-resolution covers while respecting source quality', () => {
  const ranked = rankCoverCandidates([
    {
      source: 'googleBooks',
      confidence: 0.9,
      url: 'small.jpg',
      width: 300,
      height: 450,
    },
    {
      source: 'openLibrary',
      confidence: 0.8,
      url: 'large.jpg',
      width: 1000,
      height: 1500,
    },
  ]);

  assert.equal(ranked[0].url, 'large.jpg');
  assert.ok(ranked[0].score > ranked[1].score);
});

test('matchScore treats a shared ISBN as definitive and a mismatch as zero', () => {
  const anchor = { title: 'World War Z', isbn: '9780307351937' };
  assert.equal(matchScore(anchor, { metadata: { title: 'Totally Different', isbn: '9780307351937' } }), 1);
  assert.equal(matchScore(anchor, { metadata: { title: 'World War Z', isbn: '9781401323400' } }), 0);
});

test('selectBestPerProvider keeps only each provider\'s best match to the anchor', () => {
  const anchor = { title: 'World War Z', authors: ['Max Brooks'] };
  const records = [
    { providerId: 'googleBooks', confidence: 0.9, metadata: { title: 'The Zombie Survival Guide', authors: ['Max Brooks'] } },
    { providerId: 'googleBooks', confidence: 0.6, metadata: { title: 'World War Z', authors: ['Max Brooks'] } },
    { providerId: 'openLibrary', confidence: 0.8, metadata: { title: 'World War Z', authors: ['Max Brooks'] } },
  ];
  const best = selectBestPerProvider(records, anchor);
  assert.equal(best.length, 2);
  assert.equal(best.find(r => r.providerId === 'googleBooks').metadata.title, 'World War Z');
});

test('resolution does not blend fields from unrelated search hits', () => {
  // A provider returns the wrong book first; resolving its full result set
  // must NOT pull the wrong book's publisher into the resolved record.
  const anchor = { title: 'World War Z', authors: ['Max Brooks'] };
  const raw = [
    { providerId: 'googleBooks', confidence: 0.95, metadata: { title: 'The Zombie Survival Guide', authors: ['Max Brooks'], publisher: 'Three Rivers Press' } },
    { providerId: 'googleBooks', confidence: 0.7, metadata: { title: 'World War Z', authors: ['Max Brooks'], publisher: 'Crown' } },
  ];
  const result = resolveMetadata(selectBestPerProvider(raw, anchor), {});
  assert.equal(result.metadata.title, 'World War Z');
  assert.equal(result.metadata.publisher, 'Crown');
});

test('returns a complete decision trace', () => {
  const result = resolveMetadata([
    {
      providerId: 'openLibrary',
      confidence: 0.9,
      metadata: {
        title: 'World War Z',
        authors: ['Max Brooks'],
        publisher: 'Crown',
      },
    },
  ]);

  assert.deepEqual(
    result.decisions.map(decision => decision.field),
    ['title', 'publisher', 'authors'],
  );
});

test('matchScore treats ISBN-10 and ISBN-13 of the same book as a match', () => {
  assert.equal(matchScore({ isbn: '0306406152', title: 'X' }, { metadata: { isbn: '9780306406157', title: 'X' } }), 1);
  assert.equal(matchScore({ isbn: '9780306406157' }, { metadata: { isbn: '0-306-40615-2' } }), 1);
});

test('resolveMetadata does not report ISBN-10 vs ISBN-13 of one book as a conflict', () => {
  const result = resolveMetadata([
    { providerId: 'openLibrary', confidence: 0.9, metadata: { title: 'X', isbn: '0306406152' } },
    { providerId: 'googleBooks', confidence: 0.8, metadata: { title: 'X', isbn: '9780306406157' } },
  ]);
  assert.deepEqual(result.conflicts, []);

  const real = resolveMetadata([
    { providerId: 'openLibrary', confidence: 0.9, metadata: { title: 'X', isbn: '0306406152' } },
    { providerId: 'googleBooks', confidence: 0.8, metadata: { title: 'X', isbn: '9780307351937' } },
  ]);
  assert.ok(real.conflicts.some(conflict => conflict.field === 'isbn'));
});

test('selectBestPerProvider drops a provider whose only hit is a different book', () => {
  const records = [
    { providerId: 'crossref', confidence: 0.8, metadata: { title: 'Desert ecology of arid dunes', authors: ['Smith'], description: 'unrelated', isbn: '9780306406157' } },
    { providerId: 'openLibrary', confidence: 0.8, metadata: { title: 'Dune', authors: ['Frank Herbert'] } },
  ];
  const anchor = { title: 'Dune', authors: ['Frank Herbert'] };
  const best = selectBestPerProvider(records, anchor);
  assert.deepEqual(best.map(record => record.providerId), ['openLibrary']);

  const result = resolveMetadata([
    { source: 'embedded', confidence: 0.9, metadata: anchor },
    ...best,
  ]);
  assert.equal(result.metadata.description, '');
  assert.equal(result.metadata.isbn, '');
});

test('selectBestPerProvider keeps subtitle variants and identity-less queries', () => {
  const records = [
    { providerId: 'googleBooks', confidence: 0.8, metadata: { title: 'World War Z: An Oral History of the Zombie War', authors: ['Max Brooks'] } },
  ];
  assert.equal(selectBestPerProvider(records, { title: 'World War Z', authors: ['Max Brooks'] }).length, 1);
  assert.equal(selectBestPerProvider([
    { providerId: 'crossref', metadata: { title: 'Anything' } },
  ], {}).length, 1);
});

test('another edition of the same work still matches a book by its ISBN', () => {
  const record = { sameWorkIsbn: '9780736638364', metadata: { title: 'Neuromancer', isbn: '9780441569564' } };
  assert.equal(matchScore({ title: 'Neuromancer', isbn: '9780736638364' }, record), 1);
  assert.equal(matchScore({ title: 'Neuromancer', isbn: '9780307351937' }, record), 0);
});

test('the same author or the same title alone is not a match', () => {
  const book = { title: 'A Mark of Kings', authors: ["Bryce O'Connor"] };
  assert.equal(matchScore(book, { metadata: { title: 'Iron Prince', authors: ["Bryce O'Connor"] } }), 0);
  assert.equal(matchScore(book, { metadata: { title: 'A Mark of Kings', authors: ['Jane Smith'] } }), 0);
  assert.ok(matchScore(book, { metadata: { title: 'A Mark of Kings', authors: ["Bryce O'Connor", 'Luke Chmilenko'] } }) >= 0.5);
});
