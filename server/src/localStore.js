import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readEpub, writeEpub, verifyEpubMetadata } from '@kindred/epub-core';
import { enrichLibraryItem, plainText } from './enrichment.js';

const SHELF_ID = 'lib_local';

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function normalizeList(values) {
  return [...new Set((Array.isArray(values) ? values : [values])
    .map(value => (value && typeof value === 'object' ? value['#text'] ?? value.text ?? '' : value))
    .map(value => String(value ?? '').trim())
    .filter(Boolean))];
}

function safeName(value = 'book.epub', extension = '.epub') {
  const base = path.basename(String(value)).replace(/[^a-zA-Z0-9._ -]+/g, '_').trim() || `book${extension}`;
  return base.toLowerCase().endsWith(extension) ? base : `${base}${extension}`;
}

export function createLocalStore(store, options = {}) {
  const dataDir = options.dataDir;
  const fetchImage = options.fetchImage;
  if (!dataDir) throw new Error('dataDir is required');
  let shelfId = SHELF_ID;
  const booksDir = path.join(dataDir, 'local-books');
  const coversDir = path.join(dataDir, 'covers');
  fs.mkdirSync(booksDir, { recursive: true });
  fs.mkdirSync(coversDir, { recursive: true });

  function ensureShelf() {
    const state = store.read();
    const existing = Object.values(state.libraries || {}).find(library => library.kind === 'local');
    if (existing) { shelfId = existing.id; return existing; }
    const now = new Date().toISOString();
    const shelf = {
      id: SHELF_ID,
      name: 'Local Books',
      kind: 'local',
      device: { kind: 'local', connected: false },
      createdAt: now,
      lastOpenedAt: now,
      items: [],
    };
    state.libraries = { ...(state.libraries || {}), [SHELF_ID]: shelf };
    store.write(state);
    shelfId = SHELF_ID;
    return shelf;
  }

  function items() {
    return store.get(shelfId)?.items || [];
  }

  function findDuplicate({ md5, sourceSha256 }) {
    return items().find(item => (md5 && item.md5 === md5) || (sourceSha256 && item.sourceSha256 === sourceSha256)) || null;
  }

  function bookPath(item) {
    return path.join(booksDir, `${item.id}.${item.format === 'PDF' ? 'pdf' : 'epub'}`);
  }

  function coverPath(item) {
    return path.join(coversDir, `${item.id}.img`);
  }

  function publicPath(absolute) {
    return `/api/v1/store/media/${path.basename(absolute)}`;
  }

  async function coverBytes(item, searchResult) {
    if (searchResult?.coverUrl && fetchImage) {
      try {
        const bytes = await fetchImage(searchResult.coverUrl);
        if (bytes?.byteLength) return bytes;
      } catch { /* fall back to embedded cover */ }
    }
    return null;
  }

  async function addBook(input = {}) {
    const buffer = input.buffer;
    if (!buffer?.byteLength) throw new Error('A non-empty book file is required');
    ensureShelf();

    const sourceSha256 = sha256(buffer);
    const duplicate = findDuplicate({ md5: input.md5, sourceSha256 });
    if (duplicate) return { duplicate: true, item: duplicate };

    const isPdf = String(input.format || '').toUpperCase() === 'PDF';
    const embedded = isPdf ? { metadata: {} } : readEpub(buffer);
    const now = new Date().toISOString();
    let item = {
      id: input.md5 || sourceSha256.slice(0, 24),
      type: input.type || 'book',
      title: embedded.metadata.title || input.title || input.fileName || '',
      subtitle: '',
      authors: normalizeList(embedded.metadata.authors),
      isbn: embedded.metadata.isbn || '',
      asin: '',
      publisher: embedded.metadata.publisher || input.publisher || '',
      language: embedded.metadata.language || input.language || '',
      description: plainText(embedded.metadata.description || ''),
      coverUrl: '',
      series: embedded.metadata.series || '',
      seriesIndex: embedded.metadata.seriesIndex ?? null,
      tags: input.tags?.length ? normalizeList(input.tags) : normalizeList(embedded.metadata.subjects),
      collections: [],
      format: isPdf ? 'PDF' : 'EPUB',
      fileName: safeName(input.fileName, isPdf ? '.pdf' : '.epub'),
      size: buffer.byteLength,
      source: input.source || 'annas-archive',
      sourceUrl: input.sourceUrl || '',
      md5: input.md5 || '',
      sourceSha256,
      addedAt: now,
      sync: { status: 'local' },
      metadataSource: {},
    };

    if (item.type === 'book' && !isPdf) {
      try { item = await enrichLibraryItem(item); }
      catch (error) { item.inspectionWarning = error.message; }
    }

    const embeddedCover = embedded.cover?.bytes || input.cover || null;
    const fallbackCover = embeddedCover ? null : await coverBytes(item, input.searchResult);

    const tempPath = path.join(booksDir, `.${crypto.randomUUID()}.tmp`);
    fs.writeFileSync(tempPath, buffer, { flag: 'wx' });
    let writeback = { attempted: !isPdf, verified: false };
    if (!isPdf) try {
      const patch = {
        title: item.title,
        authors: item.authors,
        language: item.language,
        publisher: item.publisher,
        description: item.description,
        isbn: item.isbn,
        series: item.series,
        seriesIndex: item.seriesIndex,
        tags: item.tags,
      };
      const output = writeEpub(fs.readFileSync(tempPath), patch, embeddedCover ? { cover: { bytes: embeddedCover } } : {});
      fs.writeFileSync(tempPath, output);
      writeback.verified = verifyEpubMetadata(fs.readFileSync(tempPath), patch).valid;
      writeback.cover = Boolean(embeddedCover);
    } catch (error) {
      writeback.reason = error.message;
    }

    const finalBuffer = fs.readFileSync(tempPath);
    item.size = finalBuffer.byteLength;
    item.sha256 = sha256(finalBuffer);
    item.writeback = writeback;

    if (fallbackCover) {
      fs.writeFileSync(coverPath(item), fallbackCover);
      item.coverUrl = publicPath(coverPath(item));
      item.metadataSource.coverUrl = 'annas-archive';
    } else if (embeddedCover) {
      const extension = embedded.cover?.mediaType === 'image/png' ? 'png' : 'jpg';
      const coverFile = path.join(coversDir, `${item.id}.${extension}`);
      fs.writeFileSync(coverFile, embeddedCover);
      item.coverUrl = publicPath(coverFile);
      item.metadataSource.coverUrl = item.metadataSource.coverUrl || 'embedded EPUB';
    }

    fs.renameSync(tempPath, bookPath(item));

    const shelf = store.get(shelfId);
    store.updateLibrary(shelfId, { items: [...(shelf?.items || []), item], lastAddedAt: now });
    return { duplicate: false, item };
  }

  function removeBook(id) {
    const item = items().find(value => value.id === id);
    if (!item) return null;
    store.updateLibrary(shelfId, { items: items().filter(value => value.id !== id) });
    fs.rmSync(bookPath(item), { force: true });
    fs.rmSync(coverPath(item), { force: true });
    fs.rmSync(path.join(coversDir, `${item.id}.jpg`), { force: true });
    fs.rmSync(path.join(coversDir, `${item.id}.png`), { force: true });
    return item;
  }

  function readBookFile(id) {
    const item = items().find(value => value.id === id);
    if (!item) return null;
    const file = bookPath(item);
    if (!fs.existsSync(file)) return null;
    return { item, buffer: fs.readFileSync(file) };
  }

  return { get shelfId() { return shelfId; }, ensureShelf, items, addBook, removeBook, readBookFile, bookPath };
}
