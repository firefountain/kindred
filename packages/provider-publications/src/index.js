import crypto from 'node:crypto';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { XMLParser } from 'fast-xml-parser';
import { imagesToPdf, jpegSize } from './pdf.js';

// Newspaper/magazine article feeds. Each edition is a reflowable EPUB digest so
// it opens like a book on the Kindle instead of a stack of PDFs.
export const PUBLICATIONS = Object.freeze([
  { id: 'publico', name: 'Público', feed: 'https://feeds.feedburner.com/PublicoRSS', site: 'https://www.publico.pt', language: 'pt-PT' },
  { id: 'observador', name: 'Observador', feed: 'https://observador.pt/feed/', site: 'https://observador.pt', language: 'pt-PT' },
  { id: 'eco', name: 'ECO', feed: 'https://eco.sapo.pt/feed/', site: 'https://eco.sapo.pt', language: 'pt-PT' },
  { id: 'rtp', name: 'RTP Notícias', feed: 'https://www.rtp.pt/noticias/rss', site: 'https://www.rtp.pt/noticias', language: 'pt-PT' },
]);

// Printed editions are PressReader-backed page images. cid is the publication
// code; the issue key is cid + YYYYMMDD + 000000 + 00 + 001001.
export const PRINT_EDITIONS = Object.freeze([
  { id: 'publico-lisboa', name: 'Público — Lisboa', cid: '2161', language: 'pt-PT' },
  { id: 'publico-porto', name: 'Público — Porto', cid: '2027', language: 'pt-PT' },
  { id: 'publico-fugas', name: 'Público — Fugas', cid: '2146', language: 'pt-PT' },
  { id: 'publico-ipsilon', name: 'Público — Ípsilon', cid: '2145', language: 'pt-PT' },
  { id: 'publico-inimigo', name: 'Inimigo Público', cid: '2143', language: 'pt-PT' },
]);

const MAX_PAGES = 160;
const FIRST_PAGE_WIDTH = 2000;
const PAGE_WIDTH = 664;
const IMAGE_BASE = 'https://i.prcdn.co/img';

const MAX_ARTICLES = 15;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT = 20_000;

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });

function escapeXml(value = '') {
  return String(value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function asArray(value) {
  return value == null ? [] : Array.isArray(value) ? value : [value];
}

function stripTags(value = '') {
  return String(value).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function decode(value = '') {
  return String(value)
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
}

function safeName(value = 'edition') {
  return String(value).normalize('NFKD').replace(/[^\w \-.]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 90) || 'edition';
}

function dateStamp(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

async function fetchText(fetchImpl, url) {
  const response = await fetchImpl(url, {
    headers: { 'User-Agent': 'Kindred/1.0 (personal feed reader)', Accept: 'text/html,application/rss+xml,application/xml' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
  });
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return response.text();
}

export function parseFeed(xml = '', site = '') {
  const parsed = parser.parse(xml);
  const channel = parsed?.rss?.channel || parsed?.feed;
  const items = asArray(channel?.item ?? channel?.entry);
  return items.map(item => {
    const linkNode = asArray(item.link).find(link => typeof link === 'string' && /^https?:/i.test(link))
      || asArray(item.link).find(link => link?.['@_href'])
      || item.link;
    const rawLink = typeof linkNode === 'string' ? linkNode : linkNode?.['@_href'] || '';
    return {
      title: decode(stripTags(item.title?.['#text'] ?? item.title ?? '')),
      link: rawLink ? new URL(rawLink, site).href : '',
      published: item.pubDate || item.published || item.updated || '',
      summary: decode(stripTags(item.description?.['#text'] ?? item.description ?? item.summary ?? '')),
    };
  }).filter(item => item.title && /^https?:/i.test(item.link));
}

export function extractArticle(html = '', baseUrl = '') {
  const source = String(html);
  const candidates = [
    /<article[^>]*id=["']story["'][^>]*>([\s\S]*?)<\/article>/i,
    /<article[^>]*>([\s\S]*?)<\/article>/i,
    /<[^>]+itemprop=["']articleBody["'][^>]*>([\s\S]*?)<\/[^>]+>/i,
    /<main[^>]*>([\s\S]*?)<\/main>/i,
    /<body[^>]*>([\s\S]*?)<\/body>/i,
  ];
  let body = '';
  for (const pattern of candidates) {
    const match = source.match(pattern);
    if (match && stripTags(match[1]).length > 400) { body = match[1]; break; }
  }
  if (!body) return '';

  body = body
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
    .replace(/<figure[\s\S]*?<\/figure>/gi, match => match)
    .replace(/<(div|section|span|aside|header|footer|form|nav|button)\b[^>]*>/gi, '')
    .replace(/<\/(div|section|span|aside|header|footer|form|nav|button)>/gi, '')
    .replace(/<(?!\/?(p|h2|h3|h4|blockquote|ul|ol|li|strong|em|b|i|a|img|br|figure|figcaption)\b)[^>]+>/gi, '')
    .replace(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>/gi, (_, href) => {
      try { return `<a href="${new URL(href, baseUrl).href}">`; } catch { return '<a>'; }
    });

  return body.trim();
}

function parseImages(body, baseUrl) {
  const images = [];
  const html = body.replace(/<img\b[^>]*>/gi, tag => {
    const src = tag.match(/\bsrc=["']([^"']+)["']/i)?.[1]
      || tag.match(/\bdata-src=["']([^"']+)["']/i)?.[1];
    if (!src) return '';
    try {
      const url = new URL(src, baseUrl).href;
      if (!/^https?:/i.test(url)) return '';
      if (images.includes(url)) return '';
      images.push(url);
      return `<img src="__IMG_${images.length - 1}__" alt="" />`;
    } catch { return ''; }
  });
  return { html, images };
}

function normalizeBody(html = '') {
  return html
    .replace(/<(p|h2|h3|h4|blockquote|ul|ol|li)\b[^>]*>/gi, '<$1>')
    .replace(/<p>\s*<\/p>/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/>(?=<)/g, '>\n');
}

function wrapParagraphs(body) {
  if (/<p\b/i.test(body)) return body;
  return body.split(/(?<=\.)\s+/).map(sentence => `<p>${sentence.trim()}</p>`).join('\n');
}

function xhtml(title, inner, language) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${escapeXml(language)}" lang="${escapeXml(language)}">
<head><meta charset="utf-8"/><title>${escapeXml(title)}</title></head>
<body>${inner}</body>
</html>`;
}

function buildEpub({ title, language, articles, images }) {
  const zip = new AdmZip();
  const uuid = crypto.randomUUID();
  zip.addFile('mimetype', Buffer.from('application/epub+zip'));
  zip.addFile('META-INF/container.xml', Buffer.from(
    '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
  ));

  const manifest = [];
  const spine = [];
  const navItems = [];

  articles.forEach((article, index) => {
    const file = `article-${index + 1}.xhtml`;
    const inner = `<h1>${escapeXml(article.title)}</h1>${article.byline ? `<p class="byline">${escapeXml(article.byline)}</p>` : ''}${article.body}`;
    zip.addFile(`OEBPS/${file}`, Buffer.from(xhtml(article.title, inner, language)));
    manifest.push(`<item id="a${index + 1}" href="${file}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="a${index + 1}"/>`);
    navItems.push(`<li><a href="${file}">${escapeXml(article.title)}</a></li>`);
  });

  images.forEach((image, index) => {
    const extension = image.extension === 'png' ? 'png' : image.extension === 'webp' ? 'webp' : 'jpg';
    const file = `img-${index + 1}.${extension}`;
    zip.addFile(`OEBPS/${file}`, image.bytes);
    manifest.push(`<item id="img${index + 1}" href="${file}" media-type="image/${extension === 'jpg' ? 'jpeg' : extension}"/>`);
  });

  zip.addFile('OEBPS/nav.xhtml', Buffer.from(xhtml(title,
    `<nav epub:type="toc" xmlns:epub="http://www.idpf.org/2007/ops"><h1>${escapeXml(title)}</h1><ol>${navItems.join('')}</ol></nav>`, language)));
  manifest.push('<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>');

  zip.addFile('OEBPS/content.opf', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="id" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:${uuid}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:language>${escapeXml(language)}</dc:language>
    <dc:creator>Kindred</dc:creator>
  </metadata>
  <manifest>${manifest.join('')}</manifest>
  <spine>${spine.join('')}</spine>
</package>`));

  return zip.toBuffer();
}

export function createPublicationsProvider(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const publications = options.publications || PUBLICATIONS;
  const printEditions = options.printEditions || PRINT_EDITIONS;

  function find(id) {
    const publication = publications.find(item => item.id === id);
    if (!publication) throw new Error(`Unknown publication: ${id}`);
    return publication;
  }

  function issueKey(cid, date) {
    const compact = date.replace(/-/g, '');
    return `${cid}${compact}00000000001001`;
  }

  async function fetchPage(key, page) {
    const width = page === 1 ? FIRST_PAGE_WIDTH : PAGE_WIDTH;
    const url = `${IMAGE_BASE}?file=${key}&page=${page}&width=${width}&format=jpg`;
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT), headers: { Accept: 'image/jpeg' } });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Page ${page} returned ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }

  function today() {
    const now = new Date();
    const local = new Date(now.getTime() + (now.getTimezoneOffset() * 60_000));
    return local.toISOString().slice(0, 10);
  }

  return {
    list() { return publications.map(({ feed, ...rest }) => rest); },
    listPrint() { return printEditions.map(({ cid, ...rest }) => rest); },

    async buildPrint(id, printOptions = {}) {
      const edition = printEditions.find(item => item.id === id);
      if (!edition) throw new Error(`Unknown print edition: ${id}`);
      const date = printOptions.date || today();
      const key = issueKey(edition.cid, date);

      const images = [];
      let page = 1;
      let misses = 0;
      while (page <= Math.min(Number(printOptions.maxPages) || MAX_PAGES, MAX_PAGES)) {
        let bytes = null;
        try { bytes = await fetchPage(key, page); }
        catch { bytes = null; }
        if (!bytes) {
          misses += 1;
          if (misses >= 2) break;
        } else {
          misses = 0;
          const size = jpegSize(bytes);
          images.push({ bytes, width: size.width, height: size.height });
        }
        page += 1;
      }
      if (!images.length) throw new Error(`No pages found for ${edition.name} on ${date}`);

      const title = `${edition.name} — ${date}`;
      return {
        buffer: imagesToPdf(images),
        fileName: `${safeName(edition.name)} ${date}.pdf`,
        title,
        count: images.length,
        format: 'PDF',
        cover: images[0].bytes,
        publication: edition.id,
        language: edition.language,
      };
    },

    async build(id, buildOptions = {}) {
      const publication = find(id);
      const limit = Math.min(Number(buildOptions.limit) || 10, MAX_ARTICLES);
      const feed = await fetchText(fetchImpl, publication.feed);
      const items = parseFeed(feed, publication.site).slice(0, limit);
      if (!items.length) throw new Error(`No articles found in ${publication.name} feed`);

      const stamp = dateStamp();
      const editionTitle = `${publication.name} — ${stamp}`;
      const articles = [];
      const images = [];

      for (const item of items) {
        try {
          const html = await fetchText(fetchImpl, item.link);
          let body = extractArticle(html, item.link);
          if (!body) continue;
          const extracted = parseImages(body, item.link);
          body = wrapParagraphs(normalizeBody(extracted.html));
          const embedded = [];
          for (const [index, imageUrl] of extracted.images.entries()) {
            try {
              const response = await fetchImpl(imageUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT) });
              if (!response.ok) continue;
              const bytes = Buffer.from(await response.arrayBuffer());
              if (bytes.byteLength > MAX_IMAGE_BYTES) continue;
              const type = (response.headers.get('content-type') || '').split(';')[0];
              const extension = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
              images.push({ bytes, extension });
              embedded.push([`__IMG_${index}__`, `img-${images.length}.${extension}`]);
            } catch { /* skip image */ }
          }
          for (const [token, file] of embedded) body = body.split(token).join(file);
          body = body.replace(/__IMG_\d+__/g, '');
          articles.push({ title: item.title, body, byline: item.summary.slice(0, 160) });
        } catch { /* skip failed article */ }
      }

      if (!articles.length) throw new Error(`Could not read any ${publication.name} articles`);
      const buffer = buildEpub({ title: editionTitle, language: publication.language, articles, images });
      return {
        buffer,
        fileName: `${safeName(publication.name)} ${stamp}.epub`,
        title: editionTitle,
        publication: publication.id,
        count: articles.length,
      };
    },
  };
}
