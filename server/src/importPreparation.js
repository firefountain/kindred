import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeEpubFileSafely } from './epubWriteback.js';

function safeName(value = 'book.epub') {
  return path.basename(String(value)).replace(/[^a-zA-Z0-9._ -]+/g, '_');
}

const PATCHABLE_FIELDS = [
  'title', 'authors', 'language', 'publisher', 'description', 'isbn', 'series', 'seriesIndex', 'tags',
];

function metadataPatch(review = {}) {
  // Only write back fields the reviewer actually provided. Emitting `undefined`
  // for untouched fields makes verification demand they be cleared, which fails
  // against values the EPUB legitimately keeps (e.g. its original identifier).
  const patch = {};
  for (const key of PATCHABLE_FIELDS) {
    if (review[key] !== undefined) patch[key] = review[key];
  }
  return patch;
}

export function prepareReviewedBook(book, review = {}, options = {}) {
  const extension = String(book.extension || path.extname(book.fileName)).toLowerCase();
  // The book may carry its bytes eagerly (book.buffer) or lazily (book.load()).
  const sourceBytes = book.buffer ?? book.load?.();
  if (!sourceBytes) throw new Error(`No bytes available for ${book.fileName}.`);
  if (extension !== '.epub') {
    return {
      ...book,
      uploadBuffer: Buffer.from(sourceBytes),
      writeback: { attempted: false, verified: false, reason: 'format-not-epub' },
    };
  }

  const workspace = fs.mkdtempSync(path.join(options.tempRoot || os.tmpdir(), 'kindred-import-'));
  const filePath = path.join(workspace, `${crypto.randomUUID()}-${safeName(book.fileName)}`);
  const backupDir = path.join(workspace, 'backups');

  try {
    fs.writeFileSync(filePath, sourceBytes, { flag: 'wx' });
    const result = writeEpubFileSafely(filePath, metadataPatch(review), {
      backupDir,
      cover: options.cover,
    });
    const uploadBuffer = fs.readFileSync(filePath);

    return {
      ...book,
      size: uploadBuffer.byteLength,
      uploadBuffer,
      writeback: {
        attempted: true,
        verified: true,
        originalSha256: result.originalSha256,
        writtenSha256: result.writtenSha256,
        originalBytes: result.originalBytes,
        writtenBytes: result.writtenBytes,
        metadata: result.metadata,
      },
    };
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

export function matchReviewedMetadata(books, reviews = []) {
  // Ignore anything that is not a review object (null, strings, arrays) rather
  // than crashing on `review.sha256`; the route rejects such payloads first.
  reviews = (Array.isArray(reviews) ? reviews : [])
    .filter(review => review && typeof review === 'object' && !Array.isArray(review));
  const byHash = new Map(
    reviews
      .filter(review => review.sha256)
      .map(review => [String(review.sha256), review]),
  );
  const byOrigin = new Map(
    reviews.map(review => [
      `${String(review.archiveName || '')}:${String(review.archivePath || review.fileName || '').toLowerCase()}`,
      review,
    ]),
  );

  return books.map(book => {
    const originKey = `${String(book.archiveName || '')}:${String(book.archivePath || book.fileName || '').toLowerCase()}`;
    return {
      book,
      review: byHash.get(book.sha256) || byOrigin.get(originKey) || null,
    };
  });
}
