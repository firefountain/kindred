import AdmZip from 'adm-zip';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import { normalizeIsbn } from './isbn.js';

export { isbn10To13, isValidIsbn10, isValidIsbn13, normalizeIsbn } from './isbn.js';

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  // Round-trip XML comments instead of silently dropping them on writeback.
  commentPropName: '#comment',
  // Keep every value as a string: ISBNs like 0306406152 and titles like "007"
  // must not be coerced into numbers.
  parseTagValue: false,
  parseAttributeValue: false,
  // The builder would re-emit a parsed <?xml?> node; we write exactly one
  // declaration ourselves.
  ignoreDeclaration: true,
});
const builder = new XMLBuilder({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  format: true,
  suppressEmptyNode: false,
  commentPropName: '#comment',
});

const ZIP_STORED = 0;
const SERIES_ID = 'kindred-series';

const asArray = value => value == null ? [] : Array.isArray(value) ? value : [value];
const text = value => {
  if (value == null) return '';
  if (Array.isArray(value)) return text(value[0]);
  if (typeof value === 'object') return String(value['#text'] ?? '');
  return String(value);
};
const clean = value => String(value ?? '').trim();
const unique = values => [...new Set(asArray(values).map(clean).filter(Boolean))];
// For XML nodes (which may be objects carrying attributes): map through text().
const uniqueText = nodes => unique(asArray(nodes).map(text));
const isObject = value => value != null && typeof value === 'object' && !Array.isArray(value);

// Store a list back on a metadata key: omitted when empty, scalar when single.
function assign(target, key, list) {
  if (!list.length) delete target[key];
  else target[key] = list.length === 1 ? list[0] : list;
}

function openZip(input) {
  const isOpenArchive =
    input &&
    typeof input.getEntry === 'function' &&
    typeof input.getEntries === 'function' &&
    typeof input.toBuffer === 'function';

  try {
    // noSort keeps the archive's own entry order (mimetype first) instead of
    // adm-zip's default alphabetical sort.
    return isOpenArchive ? input : new AdmZip(input, { noSort: true });
  } catch (error) {
    throw new Error(`Invalid EPUB archive: ${error.message}`);
  }
}

function packageDocument(zip) {
  const containerEntry = zip.getEntry('META-INF/container.xml');
  if (!containerEntry) throw new Error('Invalid EPUB: META-INF/container.xml is missing.');

  const container = parser.parse(containerEntry.getData().toString('utf8'));
  const opfPath = asArray(container?.container?.rootfiles?.rootfile)[0]?.['@_full-path'];
  const opfEntry = opfPath && zip.getEntry(opfPath);
  if (!opfEntry) throw new Error('Invalid EPUB: OPF package was not found.');

  const parsed = parser.parse(opfEntry.getData().toString('utf8'));
  if (!parsed?.package) throw new Error('Invalid EPUB: OPF package root is missing.');
  return { opfPath, parsed, packageNode: parsed.package };
}

function packageVersion(packageNode) {
  const version = Number.parseFloat(packageNode?.['@_version']);
  return Number.isFinite(version) ? version : 2;
}

function relativePath(opfPath, href) {
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const parts = `${base}${decodeURIComponent(href)}`.replace(/\\/g, '/').split('/');
  const result = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') result.pop();
    else result.push(part);
  }
  return result.join('/');
}

function coverItem(packageNode) {
  const metadata = packageNode.metadata || {};
  const manifest = asArray(packageNode.manifest?.item);
  const coverId = asArray(metadata.meta).find(item => item?.['@_name'] === 'cover')?.['@_content'];
  return manifest.find(candidate =>
    candidate?.['@_id'] === coverId ||
    String(candidate?.['@_properties'] || '').split(/\s+/).includes('cover-image')
  ) || null;
}

function coverInfo(zip, opfPath, packageNode) {
  const item = coverItem(packageNode);
  if (!item?.['@_href']) return null;
  const path = relativePath(opfPath, item['@_href']);
  const entry = zip.getEntry(path);
  return entry ? { path, item, mediaType: item['@_media-type'] || 'image/jpeg', bytes: entry.getData() } : null;
}

/** Identify an image from its magic bytes; '' when unrecognised. */
export function detectImageMediaType(bytes) {
  const data = Buffer.from(bytes ?? []);
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.length >= 6 && /^GIF8[79]a$/.test(data.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (data.length >= 12 && data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return '';
}

const refinesId = item => {
  const ref = clean(item?.['@_refines']);
  return ref.startsWith('#') ? ref.slice(1) : '';
};

// The EPUB3 series collection: prefer one refined as collection-type "series".
function seriesCollection(metas) {
  const collections = metas.filter(item => item?.['@_property'] === 'belongs-to-collection');
  return collections.find(collection => {
    const id = collection?.['@_id'];
    return id && metas.some(item =>
      item?.['@_property'] === 'collection-type' &&
      refinesId(item) === id &&
      clean(text(item)) === 'series');
  }) || collections[0] || null;
}

function seriesInfo(metadata) {
  const metas = asArray(metadata.meta);
  const name = metas.find(item => item?.['@_name'] === 'calibre:series');
  const index = metas.find(item => item?.['@_name'] === 'calibre:series_index');
  const collection = seriesCollection(metas);
  const collectionId = collection?.['@_id'];
  const epub3Index = collectionId
    ? metas.find(item => item?.['@_property'] === 'group-position' && refinesId(item) === collectionId)
    : metas.find(item => item?.['@_property'] === 'group-position');
  const rawIndex = clean(index?.['@_content'] || text(epub3Index));
  return {
    series: clean(name?.['@_content'] || text(collection)),
    seriesIndex: rawIndex === '' || Number.isNaN(Number(rawIndex)) ? null : Number(rawIndex),
  };
}

// Attribute value whose (possibly namespace-prefixed) local name matches.
function attributeByLocalName(node, localName) {
  if (!isObject(node)) return '';
  const key = Object.keys(node).find(candidate =>
    candidate.startsWith('@_') &&
    candidate.slice(2).replace(/^[^:]*:/, '').toLowerCase() === localName);
  return key ? clean(node[key]) : '';
}

/**
 * Decide whether a dc:identifier is an ISBN. It is when it declares
 * opf:scheme="ISBN", uses a urn:isbn: / isbn: prefix, or is a bare value that
 * is a checksum-valid ISBN. UUIDs, DOIs and the like are never ISBNs even if
 * their digits happen to form one. Returns { prefix, isbn } (isbn '' for an
 * ISBN-declared identifier with an invalid value) or null.
 */
function identifierIsbn(node) {
  const raw = clean(text(node));
  const prefixed = raw.match(/^(urn:isbn:|isbn:)\s*/i);
  if (prefixed) {
    const value = raw.slice(prefixed[0].length);
    return { prefix: prefixed[1], isbn: /^[\dX\s-]+$/i.test(value) ? normalizeIsbn(value) : '' };
  }
  if (attributeByLocalName(node, 'scheme').toLowerCase() === 'isbn') {
    const value = raw.replace(/^isbn(?:-1[03])?\s*/i, '');
    return { prefix: '', isbn: /^[\dX\s-]+$/i.test(value) ? normalizeIsbn(value) : '' };
  }
  if (/^[\dX\s-]+$/i.test(raw)) {
    const isbn = normalizeIsbn(raw);
    if (isbn) return { prefix: '', isbn };
  }
  return null;
}

function hasOpfNamespacePrefix(packageNode) {
  return [packageNode, packageNode.metadata].some(node =>
    isObject(node) && Object.keys(node).includes('@_xmlns:opf'));
}

/**
 * Validate an EPUB archive. The OCF rule that `mimetype` must be the first
 * entry and stored uncompressed is reported as a warning by default (many
 * real-world files violate it and are still readable) and as an error with
 * `{ strict: true }`. writeEpub always produces compliant archives and checks
 * its own output strictly.
 */
export function validateEpub(input, options = {}) {
  const errors = [];
  const warnings = [];
  let zip;
  try { zip = openZip(input); } catch (error) {
    return { valid: false, errors: [error.message], warnings };
  }

  const mimetype = zip.getEntry('mimetype');
  if (!mimetype) {
    (options.strict ? errors : warnings).push('EPUB mimetype entry is missing.');
  } else {
    if (mimetype.getData().toString('utf8').trim() !== 'application/epub+zip') {
      errors.push('EPUB mimetype entry is invalid.');
    }
    const first = zip.getEntries()[0];
    if (first?.entryName !== 'mimetype' || first.header.method !== ZIP_STORED) {
      (options.strict ? errors : warnings).push(
        'EPUB mimetype entry must be the first archive entry and stored uncompressed.');
    }
  }

  try {
    const { packageNode } = packageDocument(zip);
    const metadata = packageNode.metadata || {};
    if (!clean(text(metadata['dc:title']))) warnings.push('EPUB title is missing.');
    if (!uniqueText(metadata['dc:creator']).length) warnings.push('EPUB author is missing.');
    if (!clean(text(metadata['dc:language']))) warnings.push('EPUB language is missing.');
    if (!asArray(packageNode.manifest?.item).length) errors.push('EPUB manifest is empty.');
    if (!asArray(packageNode.spine?.itemref).length) warnings.push('EPUB spine is empty.');
  } catch (error) {
    errors.push(error.message);
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function readEpub(input) {
  const zip = openZip(input);
  const validation = validateEpub(zip);
  if (!validation.valid) throw new Error(validation.errors.join(' '));
  const { opfPath, packageNode } = packageDocument(zip);
  const metadata = packageNode.metadata || {};
  const isbn = asArray(metadata['dc:identifier'])
    .map(identifier => identifierIsbn(identifier)?.isbn)
    .find(Boolean) || '';
  const cover = coverInfo(zip, opfPath, packageNode);

  return {
    metadata: {
      title: clean(text(metadata['dc:title'])),
      authors: uniqueText(metadata['dc:creator']),
      language: clean(text(metadata['dc:language'])),
      publisher: clean(text(metadata['dc:publisher'])),
      description: clean(text(metadata['dc:description'])),
      subjects: uniqueText(metadata['dc:subject']),
      isbn,
      ...seriesInfo(metadata),
    },
    cover: cover ? { path: cover.path, mediaType: cover.mediaType, bytes: cover.bytes } : null,
    opfPath,
    validation,
  };
}

/**
 * The text of a node changed, so sort keys / transliterations attached to it
 * are stale: drop its opf:file-as attribute and the EPUB3 file-as /
 * alternate-script metas refining its id.
 */
function dropStaleRefinements(metadata, node) {
  if (!isObject(node)) return;
  for (const key of Object.keys(node)) {
    if (/^@_(?:[^:]*:)?file-as$/.test(key)) delete node[key];
  }
  const id = node['@_id'];
  if (!id) return;
  assign(metadata, 'meta', asArray(metadata.meta).filter(item =>
    !(refinesId(item) === id && ['file-as', 'alternate-script'].includes(item?.['@_property']))));
}

function withText(node, value) {
  return isObject(node) ? { ...node, '#text': value } : value;
}

/**
 * Replace the text of the first `key` element, keeping its attributes (id,
 * xml:lang, ...) so EPUB3 `refines` metas stay attached. Further elements of
 * the same name (e.g. a subtitle dc:title) are kept.
 */
function setPrimaryText(metadata, key, value, { required = false, label = key } = {}) {
  if (value === undefined) return;
  const normalized = clean(value);
  if (value === null || normalized === '') {
    if (required) throw new Error(`Cannot remove ${label}: an EPUB requires ${key}.`);
    delete metadata[key];
    return;
  }
  const nodes = asArray(metadata[key]);
  if (!nodes.length) {
    metadata[key] = normalized;
    return;
  }
  if (clean(text(nodes[0])) === normalized) return;
  const updated = withText(nodes[0], normalized);
  dropStaleRefinements(metadata, updated);
  assign(metadata, key, [updated, ...nodes.slice(1)]);
}

/**
 * Rewrite dc:creator. Nodes whose name is kept are reused untouched; renamed
 * authors take over a leftover node's attributes (id, role) with the stale
 * file-as data dropped; creators that are removed disappear along with the
 * metas refining them (see dropDanglingRefinements).
 */
function setAuthors(metadata, authors) {
  const nextAuthors = unique(authors);
  const nodes = asArray(metadata['dc:creator']);
  const currentAuthors = nodes.map(node => clean(text(node)));
  const unchanged =
    nextAuthors.length === currentAuthors.length &&
    nextAuthors.every((name, index) => name === currentAuthors[index]);
  if (unchanged) return;

  const used = new Set();
  const output = nextAuthors.map(name => {
    const index = currentAuthors.findIndex((current, position) => current === name && !used.has(position));
    if (index < 0) return null;
    used.add(index);
    return nodes[index];
  });
  for (let position = 0; position < output.length; position += 1) {
    if (output[position] !== null) continue;
    const index = nodes.findIndex((_node, candidate) => !used.has(candidate));
    if (index < 0) {
      output[position] = nextAuthors[position];
      continue;
    }
    used.add(index);
    const updated = withText(nodes[index], nextAuthors[position]);
    dropStaleRefinements(metadata, updated);
    output[position] = updated;
  }
  assign(metadata, 'dc:creator', output);
}

function setIsbn(packageNode, metadata, value) {
  const raw = clean(value);
  const isbn = normalizeIsbn(raw);
  if (raw && !isbn) throw new Error(`Invalid ISBN: "${raw}" is not a checksum-valid ISBN-10 or ISBN-13.`);

  const identifiers = asArray(metadata['dc:identifier']);
  const uniqueIdRef = packageNode['@_unique-identifier'];
  if (isbn) {
    const existingIndex = identifiers.findIndex(identifier => identifierIsbn(identifier));
    if (existingIndex >= 0) {
      const existing = identifiers[existingIndex];
      const { prefix } = identifierIsbn(existing);
      // Update the text in place so the element's id (which the package's
      // unique-identifier may reference) and any other attributes are kept.
      identifiers[existingIndex] = withText(existing, `${prefix}${isbn}`);
    } else if (packageVersion(packageNode) >= 3) {
      identifiers.push(`urn:isbn:${isbn}`);
    } else if (hasOpfNamespacePrefix(packageNode)) {
      identifiers.push({ '#text': isbn, '@_opf:scheme': 'ISBN' });
    } else {
      identifiers.push(isbn);
    }
    assign(metadata, 'dc:identifier', identifiers);
  } else {
    // Clearing the ISBN: drop ISBN identifiers, but never remove the element
    // the package's unique-identifier points at (that would dangle the ref).
    assign(metadata, 'dc:identifier', identifiers.filter(identifier =>
      !identifierIsbn(identifier) ||
      (uniqueIdRef && identifier?.['@_id'] === uniqueIdRef)));
  }
}

function collectIds(node, ids = new Set()) {
  if (Array.isArray(node)) {
    for (const child of node) collectIds(child, ids);
  } else if (isObject(node)) {
    if (node['@_id']) ids.add(String(node['@_id']));
    for (const [key, value] of Object.entries(node)) {
      if (!key.startsWith('@_')) collectIds(value, ids);
    }
  }
  return ids;
}

function setSeries(packageNode, metadata, patch) {
  const existing = seriesInfo(metadata);
  // {seriesIndex} alone keeps the current series.
  const series = patch.series === undefined ? existing.series : clean(patch.series);
  let seriesIndex;
  if (patch.seriesIndex === undefined) {
    // Keep the old position only while the book stays in the same series.
    seriesIndex = series === existing.series ? existing.seriesIndex : null;
  } else if (patch.seriesIndex === null || clean(patch.seriesIndex) === '') {
    seriesIndex = null;
  } else if (Number.isFinite(Number(patch.seriesIndex))) {
    seriesIndex = Number(patch.seriesIndex);
  } else {
    throw new Error(`Invalid series index: "${patch.seriesIndex}".`);
  }

  const metas = asArray(metadata.meta);
  const collection = seriesCollection(metas);
  // Removing the collection meta also removes the collection-type /
  // group-position metas refining it (dropDanglingRefinements).
  const remaining = metas.filter(item =>
    item !== collection &&
    item?.['@_name'] !== 'calibre:series' &&
    item?.['@_name'] !== 'calibre:series_index' &&
    // The old collection's type/position are rewritten below (its id may be
    // reused, so they would not be caught as dangling).
    !(collection?.['@_id'] && refinesId(item) === collection['@_id'] &&
      ['collection-type', 'group-position'].includes(item?.['@_property'])) &&
    // A collection without an id cannot be refined; drop its loose position.
    !(collection && !collection['@_id'] && item?.['@_property'] === 'group-position'));
  metadata.meta = remaining;

  if (series) {
    remaining.push({ '@_name': 'calibre:series', '@_content': series });
    if (seriesIndex != null) {
      remaining.push({ '@_name': 'calibre:series_index', '@_content': String(seriesIndex) });
    }
    // belongs-to-collection / refines are EPUB3-only; EPUB2 readers and
    // validators only understand the calibre name/content metas.
    if (packageVersion(packageNode) >= 3) {
      const ids = collectIds(packageNode);
      let id = collection?.['@_id'] && !ids.has(collection['@_id']) ? collection['@_id'] : SERIES_ID;
      for (let counter = 2; ids.has(id); counter += 1) id = `${SERIES_ID}-${counter}`;
      remaining.push(
        { '#text': series, '@_property': 'belongs-to-collection', '@_id': id },
        { '#text': 'series', '@_property': 'collection-type', '@_refines': `#${id}` },
      );
      if (seriesIndex != null) {
        remaining.push({ '#text': String(seriesIndex), '@_property': 'group-position', '@_refines': `#${id}` });
      }
    }
  }
  assign(metadata, 'meta', remaining);
}

/**
 * Remove metadata `meta` / `link` elements whose `refines` points at an id
 * that no longer exists (removed creators, replaced collections, ...).
 * Repeats because a removed meta may itself have been refined.
 */
function dropDanglingRefinements(packageNode, metadata) {
  for (let pass = 0; pass < 5; pass += 1) {
    const ids = collectIds(packageNode);
    let removed = false;
    for (const key of ['meta', 'link']) {
      const items = asArray(metadata[key]);
      const kept = items.filter(item => {
        const ref = clean(item?.['@_refines']);
        return !ref.startsWith('#') || ids.has(ref.slice(1));
      });
      if (kept.length !== items.length) {
        removed = true;
        assign(metadata, key, kept);
      }
    }
    if (!removed) return;
  }
}

/**
 * Rebuild the archive with `mimetype` as the first, STORED entry (OCF
 * requirement; Kindle / ADE reject otherwise), copying every other entry in
 * its original order and applying `replacements` (Map path -> Buffer). The
 * input archive is never mutated.
 */
function buildArchive(zip, replacements) {
  const output = new AdmZip(undefined, { noSort: true });
  output.addFile('mimetype', Buffer.from('application/epub+zip'));
  output.getEntry('mimetype').header.method = ZIP_STORED;
  for (const entry of zip.getEntries()) {
    if (entry.entryName === 'mimetype') continue;
    const data = entry.isDirectory
      ? Buffer.alloc(0)
      : replacements.has(entry.entryName) ? replacements.get(entry.entryName) : entry.getData();
    output.addFile(entry.entryName, data, entry.comment || '');
    output.getEntry(entry.entryName).header.time = entry.header.time;
  }
  return output.toBuffer();
}

export function writeEpub(input, patch, options = {}) {
  const zip = openZip(input);
  const validation = validateEpub(zip);
  if (!validation.valid) throw new Error(validation.errors.join(' '));
  const { opfPath, parsed, packageNode } = packageDocument(zip);
  const metadata = packageNode.metadata || (packageNode.metadata = {});

  setPrimaryText(metadata, 'dc:title', patch.title, { required: true, label: 'the title' });
  if (patch.authors !== undefined) setAuthors(metadata, patch.authors ?? []);
  setPrimaryText(metadata, 'dc:language', patch.language, { required: true, label: 'the language' });
  setPrimaryText(metadata, 'dc:publisher', patch.publisher);
  setPrimaryText(metadata, 'dc:description', patch.description);
  if (patch.subjects !== undefined || patch.tags !== undefined) {
    assign(metadata, 'dc:subject', unique(patch.subjects ?? patch.tags ?? []));
  }
  if (patch.isbn !== undefined) setIsbn(packageNode, metadata, patch.isbn);
  if (patch.series !== undefined || patch.seriesIndex !== undefined) setSeries(packageNode, metadata, patch);

  const replacements = new Map();
  if (options.cover?.bytes) {
    const cover = coverInfo(zip, opfPath, packageNode);
    if (!cover) throw new Error('Cannot replace cover: EPUB has no manifest cover image.');
    const bytes = Buffer.from(options.cover.bytes);
    // Keep the manifest href (renaming would mean rewriting every XHTML page
    // that references the file); reading systems go by media-type, so update
    // it when the new image is a different, recognised format.
    const mediaType = detectImageMediaType(bytes);
    if (mediaType) cover.item['@_media-type'] = mediaType;
    replacements.set(cover.path, bytes);
  }

  dropDanglingRefinements(packageNode, metadata);
  replacements.set(opfPath, Buffer.from(`${XML_DECLARATION}${builder.build(parsed)}`));
  const output = buildArchive(zip, replacements);
  const outputValidation = validateEpub(output, { strict: true });
  if (!outputValidation.valid) {
    throw new Error(`EPUB write produced an invalid archive: ${outputValidation.errors.join(' ')}`);
  }
  return output;
}

export function verifyEpubMetadata(input, expected) {
  const actual = readEpub(input).metadata;
  const fields = {
    title: clean,
    authors: unique,
    language: clean,
    publisher: clean,
    description: clean,
    subjects: unique,
    isbn: normalizeIsbn,
    series: clean,
    seriesIndex: value => value == null ? null : Number(value),
  };
  const mismatches = [];
  for (const [field, normalize] of Object.entries(fields)) {
    if (!(field in expected) && !(field === 'subjects' && 'tags' in expected)) continue;
    const wanted = normalize(field === 'subjects' ? expected.subjects ?? expected.tags : expected[field]);
    const found = normalize(actual[field]);
    if (JSON.stringify(wanted) !== JSON.stringify(found)) {
      mismatches.push({ field, expected: wanted, actual: found });
    }
  }
  return { valid: mismatches.length === 0, mismatches, metadata: actual };
}

const escapeXml = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Adds a page at the very start of the reading order (before the cover page is
 * fine: Kindles open on the cover from the catalogue). `body` is trusted XHTML
 * built by the caller with escapeXml'd text.
 */
export function insertFrontPage(input, { id = 'kindred-card', title = 'About this book', body = '' } = {}) {
  const zip = openZip(Buffer.from(input));
  const container = zip.readAsText('META-INF/container.xml');
  const opfPath = container.match(/full-path="([^"]+)"/)?.[1];
  if (!opfPath) throw new Error('This EPUB has no package file');
  let opf = zip.readAsText(opfPath);
  if (opf.includes(`id="${id}"`)) return Buffer.from(input);
  const folder = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const href = `${id}.xhtml`;
  const page = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${escapeXml(title)}</title>
<style>body{font-family:serif;margin:8% 6%;line-height:1.45}h1{font-size:1.3em;margin:0 0 .2em}p{margin:.5em 0}.k{font-size:.8em;letter-spacing:.06em;text-transform:uppercase;margin-top:1.4em}.s{font-size:.85em}</style></head>
<body>${body}</body></html>`;
  zip.addFile(folder + href, Buffer.from(page, 'utf8'));
  opf = opf.replace(/<\/manifest>/, `<item id="${id}" href="${href}" media-type="application/xhtml+xml"/></manifest>`);
  opf = opf.replace(/(<spine[^>]*>)/, `$1<itemref idref="${id}"/>`);
  zip.updateFile(opfPath, Buffer.from(opf, 'utf8'));
  return zip.toBuffer();
}
export { escapeXml };
