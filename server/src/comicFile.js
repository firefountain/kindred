import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import { XMLParser } from 'fast-xml-parser';
import { plainText } from './enrichment.js';

export const COMIC_EXTENSIONS = new Set(['.cbz', '.cbr']);
const SCREEN = { width: 2480, height: 1860 }; // a Kindle Scribe held sideways, where lettering comes out about 1.5 times bigger
const STRIP = 208;
const OVERLAP = 16;
const MAX_IMAGE = 125_000;
const MARGIN = 0.012; // border kept around the art, so it does not look cut off
const MIDDLE = 172; // how light (0-255) the drawn parts of a page should be on paper-like screens; raise it if comics look dark
const xml = new XMLParser({ parseTagValue: false });
const list = value => String(value || '').split(',').map(word => word.trim()).filter(Boolean);
const execute = promisify(execFile);

// ponytail: both tools come with macOS. Elsewhere this needs bsdtar and an image library.
async function run(tool, args, options) {
  try { return await execute(tool, args, { timeout: 900_000, maxBuffer: 64 * 1024 * 1024, ...options }); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Comics need ${tool}, which is not on this computer. It comes with macOS.`);
    throw error;
  }
}

// Many .cbr files are really ZIPs and the other way round, so look inside.
export function comicFormat(bytes) {
  const start = bytes.subarray(0, 4).toString('latin1');
  if (start === 'PK\x03\x04') return 'CBZ';
  if (start === 'Rar!') return 'CBR';
  throw new Error('This is not a CBZ or CBR comic, or the file is damaged');
}

// Unpacks into a folder that is gone again afterwards; `use` gets the page files in order.
async function withPages(bytes, use) {
  comicFormat(bytes);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-comic-'));
  try {
    const unpacked = path.join(folder, 'unpacked');
    fs.mkdirSync(unpacked);
    fs.writeFileSync(path.join(folder, 'comic'), bytes);
    try { await run('bsdtar', ['--no-mac-metadata', '-xf', path.join(folder, 'comic'), '-C', unpacked]); }
    catch (error) { throw /^Comics need/.test(error.message) ? error : new Error('This comic could not be opened. It may be damaged or locked with a password.'); }
    const files = fs.readdirSync(unpacked, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()) // never a link to something outside
      .map(entry => path.relative(unpacked, path.join(entry.parentPath, entry.name)))
      .filter(name => !/(^|\/)(\.|__MACOSX\/)/.test(name));
    const pages = files.filter(name => /\.(jpe?g|png|webp|gif)$/i.test(name))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    if (!pages.length) throw new Error('There are no pages in this comic');
    const info = files.find(name => /(^|\/)comicinfo\.xml$/i.test(name));
    return await use({ folder, pages: pages.map(name => path.join(unpacked, name)), info: info && path.join(unpacked, info) });
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

// What the file says about itself (ComicInfo.xml, when it has one) and its first page.
// `listed` is how the Store had it, for files that say nothing.
export function readComic(bytes, fileName = '', listed = null) {
  return withPages(bytes, async ({ pages, info: infoFile, folder }) => {
    let info = {};
    try { info = (infoFile && xml.parse(fs.readFileSync(infoFile, 'utf8')).ComicInfo) || {}; } catch { /* the file name will do */ }
    const text = key => (typeof info[key] === 'string' ? info[key].trim() : '');
    const issue = [text('Series'), text('Number') && `#${text('Number')}`].filter(Boolean).join(' ');
    const fromName = (listed?.title || path.basename(fileName, path.extname(fileName))).replace(/_/g, ' ').replace(/\s*[([][^)\]]*[)\]]/g, '').trim();
    const people = [...list(text('Writer')), ...list(text('Penciller'))];
    const cover = path.join(folder, 'cover.jpg');
    await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '85', '--resampleHeight', '1200', pages[0], '--out', cover]);
    const ownTitle = (text('Series') && [issue, text('Title')].filter(Boolean).join(' - ')) || text('Title');
    return {
      named: Boolean(ownTitle), // the file itself says what it is
      metadata: {
        title: ownTitle || fromName,
        authors: [...new Set(people.length ? people : listed?.authors || [])],
        series: text('Series'),
        seriesIndex: text('Series') && text('Number') && Number.isFinite(Number(text('Number'))) ? Number(text('Number')) : null,
        publisher: text('Publisher'),
        language: text('LanguageISO'),
        description: plainText(text('Summary')),
        subjects: list(text('Genre')),
      },
      rightToLeft: text('Manga') === 'YesAndRightToLeft',
      cover: { bytes: fs.readFileSync(cover), mediaType: 'image/jpeg' },
    };
  });
}

// Comics are coloured for glowing screens. On e-ink, which only reflects light, dark
// pages sink into black, so each is lifted until its middle tones are readable.
// Returns the exponent for the page's curve: 1 leaves it alone, 0.35 is the most.
export function lift(tones) {
  const drawn = tones.filter(tone => tone > 12 && tone < 235); // neither solid ink nor blank paper
  if (drawn.length < tones.length * 0.1) return 1;
  const mean = drawn.reduce((sum, tone) => sum + tone, 0) / drawn.length;
  return Math.round(Math.min(1, Math.max(0.35, Math.log(MIDDLE / 255) / Math.log(mean / 255))) * 20) / 20;
}

// An uncompressed picture from sips, as rows of grey from the top down.
function readBmp(bytes) {
  const [start, width, rawHeight, bits] = [bytes.readUInt32LE(10), bytes.readInt32LE(18), bytes.readInt32LE(22), bytes.readUInt16LE(28)];
  const [height, step, row] = [Math.abs(rawHeight), bits / 8, Math.ceil(width * bits / 32) * 4];
  const tones = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    let at = start + (rawHeight > 0 ? height - 1 - y : y) * row;
    for (let x = 0; x < width; x += 1, at += step) tones[y * width + x] = step < 3 ? bytes[at] : 0.114 * bytes[at] + 0.587 * bytes[at + 1] + 0.299 * bytes[at + 2];
  }
  return { width, height, tones };
}

function writeBmp(width, height, tones) {
  const row = Math.ceil(width / 4) * 4;
  const out = Buffer.alloc(1078 + row * height);
  out.write('BM'); out.writeUInt32LE(out.length, 2); out.writeUInt32LE(1078, 10);
  out.writeUInt32LE(40, 14); out.writeInt32LE(width, 18); out.writeInt32LE(height, 22); out.writeUInt16LE(1, 26); out.writeUInt16LE(8, 28);
  for (let tone = 0; tone < 256; tone += 1) out.fill(tone, 54 + tone * 4, 57 + tone * 4);
  for (let y = 0; y < height; y += 1) out.set(tones.subarray(y * width, (y + 1) * width), 1078 + (height - 1 - y) * row);
  return out;
}

// How much plain black or white runs along each side, as shares of the page.
export function borders({ width, height, tones }) {
  const paper = tones[0] < 128 ? 0 : 255;
  const plain = at => Math.abs(tones[at] - paper) < 24;
  const clear = (count, at) => { let off = 0; for (let i = 0; i < count; i += 1) off += !plain(at(i)); return !off; };
  const run = (length, line) => { let n = 0; while (n < length * 0.15 && line(n)) n += 1; return Math.max(0, n / length - MARGIN); };
  return {
    paper,
    top: run(height, y => clear(width, x => y * width + x)),
    bottom: run(height, y => clear(width, x => (height - 1 - y) * width + x)),
    left: run(width, x => clear(height, y => y * width + x)),
    right: run(width, x => clear(height, y => y * width + width - 1 - x)),
  };
}

const stripName = (page, at) => `${String(page).padStart(5, '0')}-${String(at).padStart(4, '0')}`; // also in order when sorted by name
const escapeXml = value => String(value).replace(/[&<>"]/g, sign => `&#${sign.charCodeAt(0)};`);

// Where to cut a page into pieces that are read one after the other, at most `most` rows
// tall: between panels if it can, else where the cut meets the least lettering, which is
// dark on white and so changes tone many times along a row. Returns [from, to] rows.
export function pieces({ width, tones }, { left, right, top, bottom }, most) {
  const cost = [];
  for (let y = top; y <= bottom; y += 1) {
    let [white, changes, low, high] = [0, 0, 255, 0];
    for (let x = left; x < right; x += 1) {
      const tone = tones[Math.min(y, bottom - 1) * width + x];
      if (tone > 200) white += 1;
      if (x > left && Math.abs(tone - tones[Math.min(y, bottom - 1) * width + x - 1]) > 60) changes += 1;
      low = Math.min(low, tone); high = Math.max(high, tone);
    }
    cost.push(high - low < 40 || y === top || y === bottom ? 0 : 0.4 + (white + changes * 4) / (right - left));
  }
  // The cheapest way to reach every row; each piece costs a page turn.
  const best = [{ total: 0, from: 0 }];
  for (let to = 1; to < cost.length; to += 1) {
    best[to] = { total: Infinity, from: 0 };
    for (let from = Math.max(0, to - most); from < to; from += 1) {
      const short = Math.max(0, 0.4 - (to - from) / most); // slivers are not worth a page
      const total = best[from].total + cost[to] + 0.25 + short;
      if (total < best[to].total) best[to] = { total, from };
    }
  }
  const found = [];
  const spare = row => (cost[row] ? Math.round(most * 0.04) : 0); // a cut through a picture shows a little of it twice
  for (let to = cost.length - 1; to > 0; to = best[to].from) found.unshift([top + best[to].from - spare(best[to].from), top + to + spare(to)]);
  return found;
}

// Kindling always writes "orientation: none" (entry 124). This sets it, and takes the few
// extra bytes from the converter's own version note (535) so nothing else in the file moves.
export function lockTurn(mobi, way) {
  for (let at = mobi.indexOf('EXTH'); at >= 0; at = mobi.indexOf('EXTH', at + 4)) {
    const entries = [];
    let end = at + 12;
    for (let left = mobi.readUInt32BE(at + 8); left > 0 && end + 8 <= mobi.length; left -= 1) {
      const size = mobi.readUInt32BE(end + 4);
      if (size < 8 || end + size > mobi.length) break;
      entries.push({ type: mobi.readUInt32BE(end), value: mobi.subarray(end + 8, end + size) });
      end += size;
    }
    const [turn, note] = [124, 535].map(type => entries.find(entry => entry.type === type));
    const extra = way.length - (turn?.value.length ?? 0);
    if (!turn || !note || note.value.length < extra) continue;
    note.value = note.value.subarray(0, note.value.length - extra);
    turn.value = Buffer.from(way);
    Buffer.concat(entries.flatMap(({ type, value }) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(type); head.writeUInt32BE(value.length + 8, 4);
      return [head, value];
    })).copy(mobi, at + 12);
  }
  return mobi;
}

// A book of full-screen pictures, for kindling to turn into a Kindle file. The cover is
// shown whole; other pages are cut into pieces that are big enough to read without zooming. Kindles only
// take pictures up to 128 KB, too little for a page, so a page is a stack of strips. Each
// reaches under the next one: strips that only touch show as thin lines on the Kindle.
// ponytail: sized for a Scribe, and webtoon strips are not cut up; add either when needed.
export function comicToEpub(bytes, { title = '', rightToLeft = false } = {}) {
  return withPages(bytes, async ({ folder, pages }) => {
    const place = name => { const directory = path.join(folder, name); fs.mkdirSync(directory); return directory; };
    const [small, strips, ready] = ['small', 'strips', 'ready'].map(place);
    const names = pages.map((file, index) => {
      const name = `${index}${path.extname(file).toLowerCase()}`;
      fs.renameSync(file, path.join(folder, name));
      return name;
    });
    const sips = (...args) => run('sips', args, { cwd: folder });
    await sips('-s', 'format', 'bmp', '--resampleHeight', '620', ...names, '--out', small);

    const heights = []; // of the strips of every finished page
    for (const [index, name] of names.entries()) {
      let look;
      try { look = readBmp(fs.readFileSync(path.join(small, `${path.parse(name).name}.bmp`))); }
      catch { throw new Error(`Page ${index + 1} of this comic could not be read`); }
      const edge = borders(look);
      const exponent = lift(look.tones);
      const curve = Uint8Array.from({ length: 256 }, (_, tone) => Math.round(255 * (tone / 255) ** exponent));
      const spread = look.width > look.height;
      const box = { left: Math.round(edge.left * look.width), right: Math.round((1 - edge.right) * look.width), top: Math.round(edge.top * look.height), bottom: Math.round((1 - edge.bottom) * look.height) };
      const fold = (box.left + box.right) >> 1;
      const halves = spread ? [{ ...box, right: fold }, { ...box, left: fold }] : [box];
      if (rightToLeft) halves.reverse();
      const whole = spread || !index ? [box] : []; // the cover, and a double page before its details
      const parts = spread || index ? halves.flatMap(half => {
        const most = Math.round((half.right - half.left) * SCREEN.height / SCREEN.width * 1.06);
        return pieces(look, half, most).map(([top, bottom]) => ({ ...half, top, bottom }));
      }) : [];
      for (const group of [whole, parts].filter(list => list.length)) {
        const scale = Math.min(...group.map(part => Math.min(SCREEN.width / (part.right - part.left), SCREEN.height / (part.bottom - part.top))));
        await sips('-s', 'format', 'bmp', '--resampleHeight', String(Math.round(look.height * scale)), name, '--out', path.join(folder, 'page.bmp'));
        const page = readBmp(fs.readFileSync(path.join(folder, 'page.bmp')));
        const grow = page.height / look.height;
        for (const part of group) {
          const [left, top] = [Math.floor(part.left * grow), Math.floor(part.top * grow)];
          const [width, height] = [Math.min(SCREEN.width, page.width - left, Math.floor((part.right - part.left) * grow)), Math.min(SCREEN.height, page.height - top, Math.floor((part.bottom - part.top) * grow))];
          const [x, y] = [(SCREEN.width - width) >> 1, (SCREEN.height - height) >> 1];
          const screen = new Uint8Array(SCREEN.width * SCREEN.height).fill(edge.paper);
          for (let line = 0; line < height; line += 1) {
            for (let i = 0; i < width; i += 1) screen[(y + line) * SCREEN.width + x + i] = curve[page.tones[(top + line) * page.width + left + i]];
          }
          heights.push([]);
          for (let at = 0; at < SCREEN.height; at += STRIP) {
            const tall = Math.min(STRIP + OVERLAP, SCREEN.height - at);
            fs.writeFileSync(path.join(strips, `${stripName(heights.length - 1, at)}.bmp`), writeBmp(SCREEN.width, tall, screen.subarray(at * SCREEN.width, (at + tall) * SCREEN.width)));
            heights.at(-1).push({ at, tall });
          }
        }
      }
      // Compressed page by page, so a long comic does not fill the disk.
      let waiting = fs.readdirSync(strips);
      for (const quality of ['85', '70', '50', '30']) {
        await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', quality, ...waiting, '--out', ready], { cwd: strips });
        waiting = waiting.filter(file => fs.statSync(path.join(ready, file.replace('.bmp', '.jpg'))).size > MAX_IMAGE);
        if (!waiting.length) break;
      }
      for (const file of fs.readdirSync(strips)) fs.rmSync(path.join(strips, file));
    }
    await sips('-s', 'format', 'jpeg', '-s', 'formatOptions', '70', '--resampleHeight', '1200', names[0], '--out', path.join(folder, 'cover.jpg'));

    const zip = new AdmZip();
    const add = (name, text) => zip.addFile(name, Buffer.from(text));
    const html = (name, body) => `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${name}</title><meta name="viewport" content="width=${SCREEN.width}, height=${SCREEN.height}"/></head><body style="margin:0;padding:0">${body}</body></html>`;
    add('mimetype', 'application/epub+zip');
    add('META-INF/container.xml', '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
    zip.addFile('cover.jpg', fs.readFileSync(path.join(folder, 'cover.jpg')));
    const items = [];
    heights.forEach((parts, index) => {
      const images = parts.map(({ at, tall }) => {
        const name = stripName(index, at);
        zip.addFile(`${name}.jpg`, fs.readFileSync(path.join(ready, `${name}.jpg`)));
        items.push(`<item id="i${name}" href="${name}.jpg" media-type="image/jpeg"/>`);
        return `<div style="position:absolute;left:0;top:${at}px;width:${SCREEN.width}px;height:${tall}px"><img src="${name}.jpg" alt="" style="display:block;width:${SCREEN.width}px;height:${tall}px"/></div>`;
      });
      add(`${index}.xhtml`, html(`Page ${index + 1}`, `<div style="position:relative;width:${SCREEN.width}px;height:${SCREEN.height}px">${images.join('')}</div>`));
      items.push(`<item id="p${index}" href="${index}.xhtml" media-type="application/xhtml+xml"/>`);
    });
    add('nav.xhtml', html('Contents', '<nav epub:type="toc"><ol><li><a href="0.xhtml">Start</a></li></ol></nav>'));
    const meta = { 'fixed-layout': 'true', 'original-resolution': `${SCREEN.width}x${SCREEN.height}`, 'book-type': 'comic', 'zero-gutter': 'true', 'zero-margin': 'true', cover: 'cover', 'primary-writing-mode': rightToLeft ? 'horizontal-rl' : 'horizontal-lr' };
    add('book.opf', `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">kindred-${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32)}</dc:identifier><dc:title>${escapeXml(title)}</dc:title><dc:language>en</dc:language><meta property="rendition:layout">pre-paginated</meta>${Object.entries(meta).map(([name, content]) => `<meta name="${name}" content="${content}"/>`).join('')}</metadata><manifest><item id="cover" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${items.join('')}</manifest><spine page-progression-direction="${rightToLeft ? 'rtl' : 'ltr'}">${heights.map((_, index) => `<itemref idref="p${index}"/>`).join('')}</spine></package>`);
    return zip.toBuffer();
  });
}
