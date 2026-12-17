import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { COMIC_EXTENSIONS, comicToEpub, lockTurn } from './comicFile.js';
import { shelfName } from './localStore.js';
import { insertFrontPage } from '@kindred/epub-core';

const run = promisify(execFile);

// A Kindle does not open EPUB or comic files copied over USB. On the way out both
// become Kindle files, carrying the shelf's details.
export function createKindleConverter(dataDir, { fetchImage } = {}) {
  const own = path.join(dataDir, 'tools', 'kindling-cli');

  async function kindling(args) {
    const tool = process.env.KINDRED_KINDLING || (fs.existsSync(own) ? own : 'kindling-cli');
    try { await run(tool, args, { timeout: 300_000, maxBuffer: 64 * 1024 * 1024 }); }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error('Kindles do not open EPUB files, and the converter (kindling-cli) is not installed. The README says where to put it.');
      throw new Error(`This book could not be converted for the Kindle: ${String(error.stderr || error.message).trim().split('\n').at(-1)}`);
    }
  }

  return async function toKindle({ fileName, bytes, item = {}, frontPage = null }) {
    const extension = path.extname(fileName).toLowerCase();
    if (extension !== '.epub' && !COMIC_EXTENSIONS.has(extension)) return { filename: fileName, bytes };
    const title = item.title || path.basename(fileName, path.extname(fileName));
    let epub = COMIC_EXTENSIONS.has(extension) ? await comicToEpub(bytes, { ...item, title }) : bytes;
    // A page of what StoryGraph readers say, first in the book. Never blocks a send.
    if (frontPage && extension === '.epub') {
      try { epub = insertFrontPage(epub, frontPage); } catch { /* sent without it */ }
    }
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-kindle-'));
    const file = name => path.join(folder, name);
    try {
      fs.writeFileSync(file('book.epub'), epub);
      // The two-part .mobi is the one form whose cover shows for books copied over USB.
      await kindling(['build', file('book.epub'), '-o', file('book.mobi'), '--legacy-mobi', '--no-embed-source', '--no-validate']);
      const details = [
        `--title=${title}`,
        ...(item.authors || []).map(author => `--author=${author}`),
        ...['publisher', 'description', 'language', 'isbn'].filter(key => item[key]).map(key => `--${key}=${item[key]}`),
        ...(item.tags || []).map(tag => `--subject=${tag}`),
      ];
      const stamp = extra => kindling(['rewrite-metadata', file('book.mobi'), '-o', file('done.mobi'), ...details, ...extra]);
      // A cover picked from the web is not inside the EPUB yet.
      const cover = /^https?:/.test(item.coverUrl || '') && await fetchImage?.(item.coverUrl).catch(() => null);
      if (cover) fs.writeFileSync(file('cover'), cover);
      // Kindling can only replace a cover; a book without one is sent without one.
      await (cover ? stamp([`--cover=${file('cover')}`]).catch(() => stamp([])) : stamp([]));
      const mobi = fs.readFileSync(file('done.mobi'));
      return { filename: `${shelfName({ ...item, title })}.mobi`, bytes: COMIC_EXTENSIONS.has(extension) ? lockTurn(mobi, 'landscape') : mobi };
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  };
}
