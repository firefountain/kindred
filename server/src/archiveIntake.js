import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';

// Multer may buffer an upload in memory (file.buffer) or stream it to a temp
// file (file.path). Read whichever is present.
function uploadBytes(file) {
  if (file.buffer) return file.buffer;
  if (file.path) return fs.readFileSync(file.path);
  throw new Error(`Upload ${file.originalname || ''} has neither buffer nor path.`);
}

export const BOOK_EXTENSIONS = new Set([
  '.epub', '.mobi', '.azw', '.azw3', '.kfx', '.pdf', '.cbz', '.cbr',
]);

export const ARCHIVE_EXTENSIONS = new Set(['.zip']);

const DEFAULT_LIMITS = Object.freeze({
  maxBooks: 200,
  maxArchiveEntries: 2_000,
  maxBookBytes: 250 * 1024 * 1024,
  maxTotalBytes: 1024 * 1024 * 1024,
  maxCompressionRatio: 150,
});

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function normalizedArchivePath(value = '') {
  const input = String(value).replace(/\\/g, '/');
  const normalized = path.posix.normalize(input).replace(/^\.\//, '');
  if (
    !normalized ||
    normalized === '.' ||
    normalized.startsWith('/') ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    /^[A-Za-z]:/.test(normalized)
  ) {
    throw new Error(`Unsafe archive path: ${value}`);
  }
  return normalized;
}

function isJunkPath(value) {
  const parts = value.split('/');
  return parts.some(part =>
    !part ||
    part === '__MACOSX' ||
    part === '.DS_Store' ||
    part.startsWith('._') ||
    part.startsWith('.'),
  );
}

function directUpload(file) {
  const extension = path.extname(file.originalname).toLowerCase();
  if (!BOOK_EXTENSIONS.has(extension)) return null;
  // Hash once up front for dedupe; load the bytes lazily at upload time so we
  // don't hold every book in memory simultaneously (a disk-streamed upload is
  // re-read from file.path only when actually sent to the device).
  const bytes = uploadBytes(file);
  const digest = sha256(bytes);
  const size = bytes.byteLength;
  const memory = file.buffer ? Buffer.from(file.buffer) : null;
  const diskPath = file.path || null;
  return {
    originalUploadName: file.originalname,
    fileName: path.basename(file.originalname),
    archiveName: null,
    archivePath: null,
    extension,
    format: extension.slice(1).toUpperCase(),
    size,
    sha256: digest,
    load: () => memory ?? fs.readFileSync(diskPath),
  };
}

const ZIP_STORED = 0;
const ZIP_DEFLATED = 8;

// Inflate one entry without trusting adm-zip's getData(): the output is capped
// at the size the central directory declared, so a lying header cannot expand
// into gigabytes, and the CRC is checked against the declared value.
function safeEntryData(entry, archivePath, declaredSize) {
  const header = entry.header || {};
  if (header.encrypted) throw new Error(`${archivePath} is encrypted.`);
  const raw = entry.getCompressedData();
  let data;
  if (header.method === ZIP_STORED) {
    data = raw;
  } else if (header.method === ZIP_DEFLATED) {
    try {
      // maxOutputLength must be >= 1; a zero-length entry inflates to nothing.
      data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, declaredSize) });
    } catch (error) {
      if (error?.code === 'ERR_BUFFER_TOO_LARGE' || error instanceof RangeError) {
        throw new Error(`${archivePath} inflates beyond its declared size.`);
      }
      throw new Error(`${archivePath} could not be decompressed: ${error.message}`);
    }
  } else {
    throw new Error(`${archivePath} uses an unsupported compression method (${header.method}).`);
  }
  if (data.byteLength !== declaredSize) {
    throw new Error(`${archivePath} does not match its declared size.`);
  }
  if (typeof zlib.crc32 === 'function' && typeof header.crc === 'number' && (zlib.crc32(data) >>> 0) !== (header.crc >>> 0)) {
    throw new Error(`${archivePath} failed its CRC check.`);
  }
  return Buffer.from(data);
}

function zipUploads(file, limits, summary) {
  let zip;
  try {
    zip = new AdmZip(uploadBytes(file));
  } catch (error) {
    throw new Error(`Invalid ZIP archive ${file.originalname}: ${error.message}`);
  }

  const entries = zip.getEntries();
  if (entries.length > limits.maxArchiveEntries) {
    throw new Error(`${file.originalname} contains too many entries (${entries.length}).`);
  }

  const uploads = [];
  for (const entry of entries) {
    if (entry.isDirectory) continue;

    const archivePath = normalizedArchivePath(entry.entryName);
    if (isJunkPath(archivePath)) {
      summary.ignoredFiles += 1;
      continue;
    }

    const extension = path.extname(archivePath).toLowerCase();
    if (ARCHIVE_EXTENSIONS.has(extension)) {
      summary.nestedArchives += 1;
      continue;
    }
    if (!BOOK_EXTENSIONS.has(extension)) {
      summary.ignoredFiles += 1;
      continue;
    }

    const declaredSize = Number(entry.header?.size || 0);
    const compressedSize = Number(entry.header?.compressedSize || 0);
    if (declaredSize > limits.maxBookBytes) {
      throw new Error(`${archivePath} exceeds the per-book size limit.`);
    }
    // A zero declared size with real compressed bytes (or the reverse) is a
    // header that lies about its contents; refuse it rather than inflate it.
    if ((declaredSize === 0) !== (compressedSize === 0)) {
      throw new Error(`${archivePath} has inconsistent size headers.`);
    }
    if (
      compressedSize > 0 &&
      declaredSize / compressedSize > limits.maxCompressionRatio
    ) {
      throw new Error(`${archivePath} has a suspicious compression ratio.`);
    }
    // Enforce the total budget as we go, before inflating anything.
    summary.expandedBytes += declaredSize;
    if (summary.expandedBytes > limits.maxTotalBytes) {
      throw new Error('Expanded books exceed the total uncompressed size limit.');
    }

    const buffer = safeEntryData(entry, archivePath, declaredSize);
    if (buffer.byteLength > limits.maxBookBytes) {
      throw new Error(`${archivePath} exceeds the per-book size limit.`);
    }

    uploads.push({
      originalUploadName: file.originalname,
      fileName: path.posix.basename(archivePath),
      archiveName: file.originalname,
      archivePath,
      extension,
      format: extension.slice(1).toUpperCase(),
      size: buffer.byteLength,
      sha256: sha256(buffer),
      // Decompress lazily from the in-memory archive at upload time so only one
      // extracted book is held at once, not the whole expanded archive.
      load: () => safeEntryData(entry, archivePath, declaredSize),
    });
  }

  return uploads;
}

export function expandBookUploads(files = [], options = {}) {
  const limits = { ...DEFAULT_LIMITS, ...options };
  const summary = {
    uploadCount: files.length,
    archiveCount: 0,
    discoveredBooks: 0,
    duplicateBooks: 0,
    ignoredFiles: 0,
    nestedArchives: 0,
    totalBytes: 0,
  };
  // Running total of every inflated archive entry (including later duplicates),
  // checked before each entry is decompressed.
  Object.defineProperty(summary, 'expandedBytes', { value: 0, writable: true, enumerable: false });

  const expanded = [];
  for (const file of files) {
    const extension = path.extname(file.originalname).toLowerCase();
    if (BOOK_EXTENSIONS.has(extension)) {
      expanded.push(directUpload(file));
      continue;
    }
    if (ARCHIVE_EXTENSIONS.has(extension)) {
      summary.archiveCount += 1;
      expanded.push(...zipUploads(file, limits, summary));
      continue;
    }
    summary.ignoredFiles += 1;
  }

  const books = [];
  const seen = new Set();
  for (const book of expanded.filter(Boolean)) {
    if (seen.has(book.sha256)) {
      summary.duplicateBooks += 1;
      continue;
    }
    seen.add(book.sha256);
    summary.totalBytes += book.size;
    if (summary.totalBytes > limits.maxTotalBytes) {
      throw new Error('Expanded books exceed the total uncompressed size limit.');
    }
    books.push(book);
    if (books.length > limits.maxBooks) {
      throw new Error(`Import contains more than ${limits.maxBooks} books.`);
    }
  }

  summary.discoveredBooks = books.length;
  return { books, summary };
}
