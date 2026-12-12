import assert from 'node:assert/strict';
import test from 'node:test';
import AdmZip from 'adm-zip';
import {
  detectImageMediaType,
  readEpub,
  validateEpub,
  writeEpub,
} from '../src/index.js';

const CONTAINER = `<?xml version="1.0"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;

const EPUB3_METADATA = `
    <dc:identifier id="uid">urn:uuid:a1b2c3d4-e5f6-a7b8-c9d0-aaaaaaaaaaaa</dc:identifier>
    <dc:identifier opf:scheme="ISBN">0306406152</dc:identifier>
    <dc:title id="t1">007 &amp; Friends</dc:title>
    <meta refines="#t1" property="title-type">main</meta>
    <dc:creator id="c1">Jane Doe</dc:creator>
    <meta refines="#c1" property="role" scheme="marc:relators">aut</meta>
    <meta refines="#c1" property="file-as">Doe, Jane</meta>
    <dc:creator id="c2">Bob Roe</dc:creator>
    <meta refines="#c2" property="role" scheme="marc:relators">aut</meta>
    <dc:subject id="sub1">Thriller</dc:subject>
    <dc:language>en</dc:language>
    <meta property="belongs-to-collection" id="s">Saga</meta>
    <meta refines="#s" property="collection-type">series</meta>
    <meta refines="#s" property="group-position">2</meta>`;

// Builds an OCF-correct archive (mimetype first and STORED), like real EPUBs.
function epub({ version = '3.0', metadata = EPUB3_METADATA, cover = Buffer.from([0xff, 0xd8, 0xff, 0xe0]) } = {}) {
  const zip = new AdmZip(undefined, { noSort: true });
  zip.addFile('mimetype', Buffer.from('application/epub+zip'));
  zip.getEntry('mimetype').header.method = 0;
  zip.addFile('META-INF/container.xml', Buffer.from(CONTAINER));
  zip.addFile('OEBPS/content.opf', Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="${version}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">${metadata}
  </metadata>
  <manifest>
    <item id="cover-image" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>
    <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="chapter"/></spine>
</package>`));
  zip.addFile('OEBPS/cover.jpg', cover);
  zip.addFile('OEBPS/chapter.xhtml', Buffer.from('<html xmlns="http://www.w3.org/1999/xhtml"><body>Hi</body></html>'));
  return zip.toBuffer();
}

const opfOf = buffer => new AdmZip(buffer, { noSort: true }).getEntry('OEBPS/content.opf').getData().toString('utf8');
const refinedIds = opf => [...opf.matchAll(/refines="#([^"]+)"/g)].map(match => match[1]);
const declaredIds = opf => new Set([...opf.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));

test('written archive keeps mimetype as the first, STORED entry', () => {
  // A sorted archive (adm-zip default) puts META-INF/ before mimetype.
  const sorted = new AdmZip();
  for (const entry of new AdmZip(epub(), { noSort: true }).getEntries()) sorted.addFile(entry.entryName, entry.getData());
  const sortedBuffer = sorted.toBuffer();
  assert.ok(validateEpub(sortedBuffer).warnings.some(warning => /first archive entry/.test(warning)));
  assert.equal(validateEpub(sortedBuffer, { strict: true }).valid, false);

  for (const input of [epub(), sortedBuffer, new AdmZip(sortedBuffer)]) {
    const output = writeEpub(input, { title: 'New' });
    const first = new AdmZip(output, { noSort: true }).getEntries()[0];
    assert.equal(first.entryName, 'mimetype');
    assert.equal(first.header.method, 0);
    // Raw local header check: the archive starts with the mimetype entry.
    assert.equal(output.subarray(30, 38).toString(), 'mimetype');
    assert.equal(validateEpub(output, { strict: true }).valid, true);
  }
});

test('rewritten OPF has exactly one XML declaration', () => {
  const opf = opfOf(writeEpub(epub(), { title: 'New' }));
  assert.equal(opf.match(/<\?xml/g).length, 1);
  assert.ok(opf.startsWith('<?xml'));
});

test('numeric-looking values stay strings (ISBN-10 leading zero, "007")', () => {
  const book = readEpub(epub());
  assert.equal(book.metadata.isbn, '0306406152');
  assert.equal(book.metadata.title, '007 & Friends');
  const opf = opfOf(writeEpub(epub(), { publisher: 'P' }));
  assert.match(opf, />0306406152</);
  assert.match(opf, /007 &amp; Friends/);
});

test('creators and subjects with attributes read as text, not [object Object]', () => {
  const book = readEpub(epub());
  assert.deepEqual(book.metadata.authors, ['Jane Doe', 'Bob Roe']);
  assert.deepEqual(book.metadata.subjects, ['Thriller']);
  assert.deepEqual(validateEpub(epub()).warnings, []);
});

test('replacing title/authors keeps ids and leaves no dangling refines', () => {
  const output = writeEpub(epub(), { title: 'Other', authors: ['John Smith'] });
  const opf = opfOf(output);
  const ids = declaredIds(opf);
  for (const id of refinedIds(opf)) assert.ok(ids.has(id), `dangling refines="#${id}"`);
  assert.match(opf, /<dc:title id="t1">Other<\/dc:title>/);
  assert.match(opf, /refines="#t1" property="title-type"/);
  // Renamed author keeps id + role, stale file-as is dropped.
  assert.match(opf, /<dc:creator id="c1">John Smith<\/dc:creator>/);
  assert.match(opf, /refines="#c1" property="role"/);
  assert.doesNotMatch(opf, /Doe, Jane/);
  // Removed author's role meta is gone.
  assert.doesNotMatch(opf, /#c2/);
  assert.deepEqual(readEpub(output).metadata.authors, ['John Smith']);
});

test('keeping one author by name reuses that node with its file-as', () => {
  const opf = opfOf(writeEpub(epub(), { authors: ['Jane Doe'] }));
  assert.match(opf, /<dc:creator id="c1">Jane Doe<\/dc:creator>/);
  assert.match(opf, /Doe, Jane/);
  assert.doesNotMatch(opf, /#c2/);
});

test('seriesIndex alone keeps the existing series', () => {
  const output = writeEpub(epub(), { seriesIndex: 3 });
  const { series, seriesIndex } = readEpub(output).metadata;
  assert.equal(series, 'Saga');
  assert.equal(seriesIndex, 3);
  const opf = opfOf(output);
  assert.equal(opf.match(/group-position/g).length, 1);
  assert.equal(opf.match(/belongs-to-collection/g).length, 1);
  // Series without index keeps the index; changing series drops it.
  assert.equal(readEpub(writeEpub(epub(), { series: 'Saga' })).metadata.seriesIndex, 2);
  assert.equal(readEpub(writeEpub(epub(), { series: 'Other' })).metadata.seriesIndex, null);
});

test('UUID/DOI identifiers are never treated as ISBNs', () => {
  // These digits happen to form a checksum-valid ISBN-10 (0306406152).
  const metadata = `
    <dc:identifier id="uid">urn:uuid:0306-4061-52</dc:identifier>
    <dc:identifier>doi:10.0306/406152</dc:identifier>
    <dc:title>T</dc:title><dc:language>en</dc:language>`;
  const book = epub({ metadata });
  assert.equal(readEpub(book).metadata.isbn, '');
  const opf = opfOf(writeEpub(book, { isbn: '9780306406157' }));
  assert.match(opf, /urn:uuid:0306-4061-52/);
  assert.match(opf, /doi:10.0306\/406152/);
  assert.match(opf, /<dc:identifier>urn:isbn:9780306406157<\/dc:identifier>/);
  assert.equal(readEpub(writeEpub(book, { isbn: '9780306406157' })).metadata.isbn, '9780306406157');
});

test('ISBN detection honours prefixes, scheme and checksum; rejects invalid input', () => {
  const prefixed = epub({ metadata: '<dc:identifier id="uid">urn:isbn:080442957x</dc:identifier><dc:title>T</dc:title><dc:language>en</dc:language>' });
  assert.equal(readEpub(prefixed).metadata.isbn, '080442957X');
  assert.match(opfOf(writeEpub(prefixed, { isbn: '0306406152' })), />urn:isbn:0306406152</);
  // A bare 10-digit number that fails the checksum is not an ISBN.
  const bogus = epub({ metadata: '<dc:identifier id="uid">1234567890</dc:identifier><dc:title>T</dc:title><dc:language>en</dc:language>' });
  assert.equal(readEpub(bogus).metadata.isbn, '');
  assert.throws(() => writeEpub(epub(), { isbn: '0306406153' }), /Invalid ISBN/);
});

test('cover replacement updates the manifest media-type to the new image format', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  const output = writeEpub(epub(), {}, { cover: { bytes: png } });
  const opf = opfOf(output);
  assert.match(opf, /href="cover.jpg" media-type="image\/png"/);
  const cover = readEpub(output).cover;
  assert.equal(cover.mediaType, 'image/png');
  assert.deepEqual([...cover.bytes], [...png]);
  assert.equal(detectImageMediaType(Buffer.from('GIF89a....')), 'image/gif');
  assert.equal(detectImageMediaType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(detectImageMediaType(Buffer.from([1, 2, 3])), '');
});

test('EPUB2 series uses calibre metas only (no property/refines)', () => {
  const metadata = '<dc:identifier id="uid">x</dc:identifier><dc:title>T</dc:title><dc:language>en</dc:language>';
  const output = writeEpub(epub({ version: '2.0', metadata }), { series: 'Saga', seriesIndex: 4, isbn: '9780306406157' });
  const opf = opfOf(output);
  assert.doesNotMatch(opf, /property=/);
  assert.doesNotMatch(opf, /refines=/);
  assert.match(opf, /name="calibre:series" content="Saga"/);
  assert.match(opf, /name="calibre:series_index" content="4"/);
  assert.match(opf, /<dc:identifier opf:scheme="ISBN">9780306406157<\/dc:identifier>/);
  const { series, seriesIndex, isbn } = readEpub(output).metadata;
  assert.deepEqual({ series, seriesIndex, isbn }, { series: 'Saga', seriesIndex: 4, isbn: '9780306406157' });
});

test('refuses to delete the title or language', () => {
  assert.throws(() => writeEpub(epub(), { title: '' }), /Cannot remove the title/);
  assert.throws(() => writeEpub(epub(), { title: '   ' }), /Cannot remove the title/);
  assert.throws(() => writeEpub(epub(), { language: null }), /Cannot remove the language/);
  // Optional fields can still be cleared.
  assert.equal(readEpub(writeEpub(epub(), { publisher: '' })).metadata.publisher, '');
});
