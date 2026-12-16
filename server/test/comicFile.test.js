import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';
import { borders, comicToEpub, lift, lockTurn, pieces, readComic } from '../src/comicFile.js';
import { createLibraryStore } from '../src/libraryStore.js';
import { createLocalStore } from '../src/localStore.js';

const skip = process.platform !== 'darwin' && 'comics use tools that come with macOS';

function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head[8] = 8;
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.alloc((width + 1) * height, 200))), chunk('IEND', Buffer.alloc(0))]);
}

function comic(info) {
  const zip = new AdmZip();
  zip.addFile('Saga [x]/10.png', png(60, 100));
  zip.addFile('Saga [x]/2.png', png(120, 100)); // a double page
  zip.addFile('Saga [x]/1.png', png(50, 100));
  zip.addFile('__MACOSX/Saga [x]/._1.png', Buffer.from('junk'));
  if (info) zip.addFile('ComicInfo.xml', Buffer.from(`<ComicInfo>${info}</ComicInfo>`));
  return zip.toBuffer();
}

test('a comic becomes sideways screens of overlapping strips, a double page whole and then in pieces', { skip }, async () => {
  const open = async options => new AdmZip(await comicToEpub(comic(), options));
  const zip = await open({ title: 'Tom & "Ann"' });
  const opf = zip.readAsText('book.opf');
  assert.equal(opf.match(/<itemref /g).length, 11, 'the cover, the whole double page, three pieces of each half, three of the last page');
  assert.match(opf, /<dc:title>Tom &#38; &#34;Ann&#34;<\/dc:title>/);
  assert.match(opf, /page-progression-direction="ltr"/);
  assert.match((await open({ rightToLeft: true })).readAsText('book.opf'), /page-progression-direction="rtl"/);
  const page = zip.readAsText('1.xhtml');
  const strips = [...page.matchAll(/top:(\d+)px;width:2480px;height:(\d+)px"><img/g)].map(([, top, height]) => [Number(top), Number(height)]);
  assert.equal(strips[0][0], 0);
  strips.slice(1).forEach(([top], index) => assert.ok(top < strips[index][0] + strips[index][1], 'each strip starts above the end of the last'));
  assert.equal(strips.at(-1)[0] + strips.at(-1)[1], 1860);
  for (const entry of zip.getEntries()) if (entry.name.endsWith('.jpg')) assert.ok(entry.header.size < 128 * 1024, entry.name);
});

test('blank borders are found, whatever their colour, and a blank page is not trimmed away', () => {
  const page = (paper, ink) => ({ width: 100, height: 100, tones: Uint8Array.from({ length: 10_000 }, (_, i) => (i % 100 >= 10 && i % 100 < 95 && i >= 500 ? ink : paper)) });
  const rounded = sides => Object.fromEntries(Object.entries(sides).map(([side, share]) => [side, Number(share.toFixed(3))]));
  assert.deepEqual(rounded(borders(page(0, 120))), { paper: 0, top: 0.038, bottom: 0, left: 0.088, right: 0.038 });
  assert.deepEqual(rounded(borders(page(255, 120))), { paper: 255, top: 0.038, bottom: 0, left: 0.088, right: 0.038 });
  assert.ok(borders(page(255, 255)).top < 0.15);
});

test('details come from ComicInfo.xml, or else from the file name', { skip }, async () => {
  const told = await readComic(comic('<Series>Saga</Series><Number>1</Number><Writer>Brian K. Vaughan</Writer><Manga>YesAndRightToLeft</Manga>'), 'x.cbz');
  assert.deepEqual([told.metadata.title, told.metadata.authors, told.metadata.seriesIndex, told.rightToLeft], ['Saga #1', ['Brian K. Vaughan'], 1, true]);
  assert.equal((await readComic(comic(), 'Night_Shift v01 (2012) [Digital].cbz')).metadata.title, 'Night Shift v01');
  const listed = await readComic(comic(), 'a.cbr', { title: 'Batman / Superman Vol. 1', authors: ['Greg Pak'] });
  assert.deepEqual([listed.metadata.title, listed.metadata.authors], ['Batman / Superman Vol. 1', ['Greg Pak']], 'what the Store said, when the file says nothing');
  await assert.rejects(async () => readComic(Buffer.from('not a comic')), /not a CBZ or CBR/);
});

test('the shelf keeps a comic as it came, with its first page as the cover', { skip }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-comic-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const local = createLocalStore(createLibraryStore(dir), { dataDir: dir });
  const bytes = comic();
  const { item } = await local.addBook({ buffer: bytes, fileName: 'Saga.cbr', type: 'comic' });
  assert.deepEqual([item.type, item.format, path.basename(item.path), item.fileName], ['comic', 'CBZ', 'Saga.cbz', 'Saga.cbr.cbz']);
  assert.ok(item.coverUrl);
  assert.ok(fs.readFileSync(item.path).equals(bytes));
});

test('dark pages are lifted for e-ink; light pages and line art are left alone', () => {
  const page = (...parts) => parts.flatMap(([tone, share]) => Array(share).fill(tone));
  assert.equal(lift(page([0, 40], [50, 55], [255, 5])), 0.35);
  assert.equal(lift(page([0, 10], [110, 60], [255, 30])), 0.45);
  assert.equal(lift(page([0, 10], [190, 40], [255, 50])), 1);
  assert.equal(lift(page([0, 30], [60, 5], [255, 65])), 1);
});

test('a page is cut between its panels, and through the art only when it must', () => {
  const page = gaps => ({ width: 100, height: 300, tones: Uint8Array.from({ length: 30_000 }, (_, i) => (gaps.includes(Math.floor(i / 100)) ? 0 : i % 7 * 30)) });
  const box = { left: 0, right: 100, top: 0, bottom: 300 };
  assert.deepEqual(pieces(page([100, 200]), box, 160), [[0, 100], [100, 200], [200, 300]]);
  assert.deepEqual(pieces(page([75, 150, 225]), box, 160), [[0, 150], [150, 300]]);
  const [first, second, ...rest] = pieces(page([]), box, 160);
  assert.equal(rest.length, 0);
  assert.ok(first[0] === 0 && second[1] === 300 && second[0] < first[1], 'nothing is lost, and the cut is shown twice');
});

test('the sideways setting is written without moving the rest of the file', () => {
  const entry = (type, value) => { const head = Buffer.alloc(8); head.writeUInt32BE(type); head.writeUInt32BE(value.length + 8, 4); return Buffer.concat([head, Buffer.from(value)]); };
  const exth = (turn, note) => Buffer.concat([Buffer.from('xxEXTH'), Buffer.from([0, 0, 0, 0, 0, 0, 0, 3]), entry(124, turn), entry(535, note), entry(100, 'Ann'), Buffer.from('rest')]);
  assert.deepEqual(lockTurn(exth('none', '0730-890adc2'), 'landscape'), exth('landscape', '0730-89'));
});
