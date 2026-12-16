import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readEpub, writeEpub, verifyEpubMetadata } from '@kindred/epub-core';
import { enrichLibraryItem, plainText } from './enrichment.js';
import { comicFormat, readComic } from './comicFile.js';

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

const extensionOf = item => (['PDF', 'CBZ', 'CBR'].includes(item.format) ? `.${item.format.toLowerCase()}` : '.epub');

// A name people can read in Finder. Kept short enough for any disk.
export function shelfName(item) {
  const name = [item.title || 'Untitled', item.authors?.[0]].filter(Boolean).join(' - ')
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  return (name.slice(0, 80).toWellFormed().replace(/[. ]+$/, '') || 'Untitled');
}

// Never an existing file: the folder may hold things that are not Kindred's.
function freePath(directory, item) {
  const extension = extensionOf(item);
  for (let copy = 1; ; copy += 1) {
    const candidate = path.join(directory, `${shelfName(item)}${copy > 1 ? ` ${copy}` : ''}${extension}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
}

export function createLocalStore(store, options = {}) {
  const dataDir = options.dataDir;
  const fetchImage = options.fetchImage;
  if (!dataDir) throw new Error('dataDir is required');
  let shelfId = SHELF_ID;
  const defaultDir = path.join(dataDir, 'local-books');
  const coversDir = path.join(dataDir, 'covers');
  fs.mkdirSync(defaultDir, { recursive: true });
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

  // Where new books go. Each book remembers its own path, so books stay
  // findable whatever this says.
  function booksDir() {
    return options.booksDir?.() || defaultDir;
  }

  function usableFolder(directory) {
    try {
      if (!fs.statSync(directory).isDirectory()) throw new Error('not a folder');
      fs.accessSync(directory, fs.constants.W_OK);
    } catch {
      throw new Error(`Kindred cannot save in ${directory}. Connect the drive it is on, or choose another folder in Settings.`);
    }
    return directory;
  }

  // Copies and checks every book before anything is switched over or deleted, so
  // a full disk or an unplugged drive leaves the old files in use.
  // ponytail: synchronous, so nothing can be added midway; make it a job if shelves reach thousands.
  function moveBooks(directory, remember) {
    usableFolder(directory);
    const moves = new Map();
    let missing = 0;
    try {
      for (const item of items()) {
        const from = bookPath(item);
        if (item.path && path.dirname(from) === directory) continue;
        if (!fs.existsSync(from)) { missing += 1; continue; }
        const to = freePath(directory, item);
        fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
        moves.set(item.id, { from, to });
        if (!fs.readFileSync(from).equals(fs.readFileSync(to))) throw new Error(`${path.basename(to)} did not copy correctly. Nothing was moved.`);
      }
      remember(directory);
      if (moves.size) store.updateLibrary(shelfId, { items: items().map(item => (moves.has(item.id) ? { ...item, path: moves.get(item.id).to } : item)) });
    } catch (error) {
      for (const { to } of moves.values()) fs.rmSync(to, { force: true });
      throw error;
    }
    for (const { from } of moves.values()) {
      try { fs.rmSync(from, { force: true }); } catch { /* a spare copy is left behind */ }
    }
    return { moved: moves.size, missing };
  }

  function bookPath(item) {
    return item.path || path.join(defaultDir, `${item.id}${extensionOf(item)}`);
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

    usableFolder(booksDir());

    const isComic = input.type === 'comic';
    const format = isComic ? comicFormat(buffer) : String(input.format || '').toUpperCase() === 'PDF' ? 'PDF' : 'EPUB';
    const isEpub = format === 'EPUB';
    const embedded = isComic ? await readComic(buffer, input.fileName, input.searchResult) : isEpub ? readEpub(buffer) : { metadata: {} };
    if (isComic && options.describeComic) {
      const own = embedded.metadata;
      const found = await options.describeComic(embedded.named ? own.title : input.searchResult?.title || input.fileName, own.authors).catch(() => null);
      if (found) {
        // The file's own details come first; the catalogue fills the gaps.
        if (!embedded.named && found.authors.length) own.authors = found.authors;
        const fill = { authors: found.authors, description: found.description, subjects: found.tags, ...(!own.series && { series: found.series, seriesIndex: found.seriesIndex }) };
        for (const [key, value] of Object.entries(fill)) if (!(Array.isArray(own[key]) ? own[key].length : own[key]) && value != null) own[key] = value;
        if (!embedded.named) own.title = found.title || own.title;
      }
    }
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
      format,
      fileName: safeName(input.fileName, extensionOf({ format })),
      ...(embedded.rightToLeft && { rightToLeft: true }),
      size: buffer.byteLength,
      source: input.source || 'annas-archive',
      sourceUrl: input.sourceUrl || '',
      md5: input.md5 || '',
      sourceSha256,
      addedAt: now,
      sync: { status: 'local' },
      metadataSource: {},
    };

    if (item.type === 'book' && isEpub) {
      try { item = await enrichLibraryItem(item); }
      catch (error) { item.inspectionWarning = error.message; }
    }

    const embeddedCover = embedded.cover?.bytes || input.cover || null;
    const fallbackCover = embeddedCover ? null : await coverBytes(item, input.searchResult);

    // From here on nothing waits, so the folder cannot change underneath.
    const tempPath = path.join(booksDir(), `.${crypto.randomUUID()}.tmp`);
    fs.writeFileSync(tempPath, buffer, { flag: 'wx' });
    let writeback = { attempted: isEpub, verified: false };
    if (isEpub) try {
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
      item.metadataSource.coverUrl = item.metadataSource.coverUrl || (isComic ? 'embedded' : 'embedded EPUB');
    }

    item.path = freePath(booksDir(), item);
    fs.renameSync(tempPath, item.path);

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

  return { get shelfId() { return shelfId; }, ensureShelf, items, addBook, removeBook, readBookFile, bookPath, booksDir, moveBooks };
}
