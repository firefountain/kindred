import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { scanKindleMtp } from '../src/kindleMtp.js';
import { inferTitleAndAuthors, resolveKindleItems } from '../src/kindleResolver.js';
import { readSidecars } from '../src/kindleSidecar.js';
import { createLibraryStore } from '../src/libraryStore.js';
import { createReading } from '../src/reading.js';
import { createFakeKindle } from './support/fakeMtp.js';

// Writes the Kindle's own format, as documented by the KRDS projects.
const byte = value => Buffer.from([value & 0xff]);
const number = (size, method, value) => { const buffer = Buffer.alloc(size); buffer[method](value); return buffer; };
const int = value => Buffer.concat([byte(1), number(4, 'writeInt32BE', value)]);
const long = value => Buffer.concat([byte(2), number(8, 'writeBigInt64BE', BigInt(value))]);
const double = value => Buffer.concat([byte(4), number(8, 'writeDoubleBE', value)]);
const bare = text => Buffer.concat([byte(0), number(2, 'writeUInt16BE', Buffer.byteLength(text)), Buffer.from(text)]);
const text = value => Buffer.concat([byte(3), value ? bare(value) : byte(1)]);
const object = (name, ...values) => Buffer.concat([byte(-2), bare(name), ...values, byte(-1)]);
const sidecar = (...objects) => Buffer.concat([Buffer.from('00000000001ab126', 'hex'), long(1), int(objects.length), ...objects]);

const READ = Date.UTC(2026, 11, 10, 12);
const MARK = Date.UTC(2026, 11, 8, 12);
const timer = (ms, words, percent) => object('timer.model', long(0), long(ms), long(words), double(percent), object('timer.average.calculator', int(0)));
const progress = sidecar(timer(3_600_000, 15_000, 0.4), object('lpr', Buffer.concat([byte(7), byte(2)]), text('AQ:34461'), long(READ)), object('fpr', text('AQ:34461'), long(-1), long(-1), text(''), text('')));
const notes = sidecar(object('annotation.cache.object', int(2),
  int(0), object('saved.avl.interval.tree', int(1), object('annotation.personal.bookmark', text('1'), text('1'), long(MARK), long(MARK), text(''))),
  int(1), object('saved.avl.interval.tree', int(1), object('annotation.personal.highlight', text('5'), text('9'), long(MARK), long(MARK), text('')))));

const folder = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-reading-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('reads progress, time and highlights from a book\'s own files', () => {
  const found = readSidecars([notes, progress]);
  assert.deepEqual([found.percent, found.ms, found.words, found.lastReadAt, found.marks, found.positions.lpr], [0.4, 3_600_000, 15_000, READ, [MARK], 'AQ:34461']);
  // Unknown additions, cut-off files and other files lose nothing that came before.
  assert.equal(readSidecars([Buffer.concat([progress, byte(8), byte(1)])]).percent, 0.4);
  assert.equal(readSidecars([progress.subarray(0, progress.length - 60)]).ms, 3_600_000);
  assert.equal(readSidecars([Buffer.from('not a kindle file'), Buffer.alloc(0)]), null);
});

test('a scan brings reading progress along', async () => {
  const { device, FakeMtp } = createFakeKindle({ files: { 'documents/Dune.kfx': 'x' } });
  device.objects.set(900, { handle: 900, name: 'Dune.sdr', parent: device.documents, folder: true });
  device.objects.set(901, { handle: 901, name: 'Dune123.yjf', parent: 900, bytes: new Uint8Array(progress) });
  device.objects.set(902, { handle: 902, name: 'Dune123.yjr', parent: 900, bytes: new Uint8Array(notes) });
  const { reading } = await scanKindleMtp({ Mtp: FakeMtp });
  assert.deepEqual(reading.map(entry => [entry.path, entry.percent, entry.marks.length]), [['Dune.sdr', 0.4, 1]]);
  assert.ok(!device.log.some(name => /Delete|Send/.test(name)));
});

test('keeps a history, joins the shelf copy, and counts time between scans', t => {
  const dir = folder(t);
  let clock = Date.UTC(2026, 11, 1);
  const reading = createReading(dir, { now: () => clock });
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const kindle = { id: 'k', kind: 'kindle-mtp', items: [{ id: 'k1', type: 'book', title: 'Dune: A Novel', authors: ['Herbert, Frank'], relativePath: 'Dune.epub' }, { id: 'd', type: 'dictionary', title: 'Words', relativePath: 'Words.azw' }] };
  const shelf = { id: 's', kind: 'local', items: [{ id: 's1', type: 'book', title: 'Dune', authors: ['Frank Herbert'] }, { id: 's2', type: 'book', title: 'Emma', authors: ['Jane Austen'] }] };
  const scan = (ms, percent, readAt) => reading.addScan([{ path: 'Dune.sdr', ms, words: ms / 240, percent, lastReadAt: readAt, marks: [readAt], times: [readAt], positions: {} }, { path: 'Words.sdr', ms: HOUR, percent: 0.1, marks: [], times: [], positions: {} }], kindle);
  const view = () => reading.view([kindle, shelf]);

  scan(2 * HOUR, 0.4, clock - DAY);
  scan(2 * HOUR, 0.4, clock - DAY); // nothing new
  let [book] = view().books;
  assert.equal(view().books.length, 1);
  assert.deepEqual([book.percent, book.status, book.ms, book.itemIds, Math.round(book.msLeft / HOUR)], [0.4, 'reading', 2 * HOUR, ['k1', 's1'], 3]);
  assert.equal(view().wordsPerMinute, 250);
  assert.equal(view().weeks.reduce((sum, week) => sum + week.ms, 0), 0); // no dates for time before the first scan

  clock += 5 * DAY;
  scan(5 * HOUR, 0.97, clock - DAY);
  [book] = view().books;
  assert.deepEqual([book.status, book.finishedAt, book.ms], ['finished', clock - DAY, 5 * HOUR]);
  assert.equal(view().weeks.at(-1).ms, 3 * HOUR);

  // The Kindle started counting again: an hour more, not four fewer.
  clock += DAY;
  scan(HOUR, 0.05, clock);
  assert.equal(view().books[0].ms, 6 * HOUR);

  reading.setPercent(shelf.items[0], shelf, 1); // the shelf copy speaks for the same book
  reading.setPercent(shelf.items[1], shelf, 0.25);
  const { books } = createReading(dir, { now: () => clock }).view([kindle, shelf]);
  assert.deepEqual(books.map(entry => [entry.title, entry.percent, entry.by]).sort(), [['Dune: A Novel', 1, 'you'], ['Emma', 0.25, 'you']]);

  // A book taken off the Kindle is still a book you read.
  assert.equal(reading.view([]).books.length, 2);
  fs.writeFileSync(path.join(dir, 'reading.json'), '{oops');
  assert.throws(() => reading.setPercent(shelf.items[0], shelf, 0.5));
  assert.equal(fs.readFileSync(path.join(dir, 'reading.json'), 'utf8'), '{oops');
});

test('Kindle file names give clean titles, also for books scanned before', t => {
  const names = ['The Lies of Locke Lamora_B22199F5AF4F4689B2501BF53BBF2761.sdr', 'Weir, Andy - Project Hail Mary A Novel_F057B0192BBD401B8108871A81E2D96B.sdr', 'Co-Intelligence - Living and Working with AI_BF8C5840D45E47BD883F364C0814C60E.sdr', 'Dune - Frank Herbert.epub'.replace('.epub', '.sdr')];
  assert.deepEqual(names.map(inferTitleAndAuthors), [
    { title: 'The Lies of Locke Lamora', authors: [] }, { title: 'Project Hail Mary A Novel', authors: ['Weir, Andy'] },
    { title: 'Co-Intelligence - Living and Working with AI', authors: [] }, { title: 'Dune', authors: ['Frank Herbert'] },
  ]);
  const onDevice = [['The Plague (Book 1) - Rich.mobi', false], ['The Plague (Book 1) - Rich.sdr', true], ['Neuromancer.sdr', true]]
    .map(([filename, isFolder], handle) => [handle, { handle, filename, isFolder }]);
  assert.deepEqual(resolveKindleItems(new Map(onDevice), info => `/documents/${info.filename}`).map(item => item.fileName),
    ['Neuromancer.sdr', 'The Plague (Book 1) - Rich.mobi'], 'a notes folder beside its book is not a second book');
  const store = createLibraryStore(folder(t));
  const scan = (title, source) => store.saveScan({ device: { serialNumber: 'x' }, items: [{ id: 'a', title, authors: [], metadataSource: { title: source, authors: 'missing' } }] }).items[0];
  scan('Dune B22199F5', 'device filename');
  const library = scan('Dune', 'device filename');
  assert.equal(library.title, 'Dune');
  store.updateItem(store.list()[0].id, 'a', { title: 'My Dune' });
  assert.equal(scan('Dune', 'device filename').title, 'My Dune');
});
