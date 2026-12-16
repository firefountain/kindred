function decode(value = '') {
  return String(value)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

export function stripTags(value = '') {
  return decode(String(value).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function absolute(value, baseUrl) {
  try { return new URL(value, baseUrl).href; } catch { return ''; }
}

function parseSize(value = '') {
  // Whole words only: an md5 such as "...c3b5..." is not "3 B".
  const match = String(value).match(/\b(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)\b/i);
  if (!match) return null;
  const unit = match[2].toUpperCase();
  const factor = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }[unit];
  return Math.round(Number(match[1]) * factor);
}

function parseFormat(value = '') {
  const match = String(value).match(/\b(epub|pdf|mobi|azw3?|fb2|djvu|cbz|cbr|txt)\b/i);
  return match ? match[1].toLowerCase() : '';
}

function parseYear(value = '') {
  const match = String(value).match(/\b(1[5-9]\d{2}|20\d{2})\b/);
  return match ? Number(match[1]) : null;
}

// The author link is marked only by its icon. Semicolons separate people; a
// comma may sit inside one name ("Wells, H. G."), so it only splits a list of
// three or more that are mostly full names ("Garth Ennis, Jacen Burrows, Juanmar").
function parseAuthors(block) {
  const link = block.match(/<a\b[^>]*>\s*<span[^>]*mdi--user-edit[^>]*><\/span>([\s\S]*?)<\/a>/i);
  return stripTags(link?.[1])
    .replace(/\s*\[[^\]]*\]\s*$/, '') // the same names again, as catalogued
    .replace(/\s*\([^)]*\)/g, '') // "(artist, cover)": before the commas are read
    .split(';')
    .flatMap(entry => {
      const names = entry.split(',').map(name => name.trim()).filter(Boolean);
      return names.length > 2 && names.filter(name => name.includes(' ')).length > names.length / 2 ? names : [entry];
    })
    .map(name => name.replace(/,\s*\d{4}\s*-\s*(?:\d{4})?\s*$/, '').trim())
    .filter(Boolean);
}

// Reads the visible line "EPUB · 0.7MB · 2015". Scanning the whole record
// instead picks up sizes and years from ids, scripts and titles.
function parseDetails(block) {
  const line = block.match(/\b(epub|pdf|mobi|azw3?|fb2|djvu|cbz|cbr|txt)\s*·\s*([\d.]+\s*[KMG]?B)\b(?:\s*·\s*(\d{4})\b)?/i);
  return { format: line?.[1].toLowerCase() || '', size: parseSize(line?.[2]), year: line?.[3] ? Number(line[3]) : null };
}

function firstAttr(block, attribute) {
  const match = block.match(new RegExp(`<img[^>]+${attribute}=["']([^"']+)["']`, 'i'));
  return match ? decode(match[1]) : '';
}

export function parseAnnasResults(html, baseUrl) {
  const text = String(html);
  const occurrences = [...text.matchAll(/\/md5\/[a-f0-9]{32}/gi)];
  const results = [];
  const seen = new Set();

  occurrences.forEach((occurrence, index) => {
    const md5 = occurrence[0].slice('/md5/'.length).toLowerCase();
    if (seen.has(md5)) return;
    seen.add(md5);

    let next = index + 1;
    while (next < occurrences.length && occurrences[next][0].slice('/md5/'.length).toLowerCase() === md5) next += 1;
    const end = occurrences[next]?.index ?? Math.min(text.length, occurrence.index + 6000);
    const block = text.slice(Math.max(0, occurrence.index - 500), end);
    const ownAnchor = new RegExp(`<a\\b[^>]*href=["']/md5/${md5}["'][^>]*>([\\s\\S]*?)<\\/a>`, 'i');
    const titled = block.match(ownAnchor)?.[1];
    const fallbackTitle = [...block.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)]
      .map(match => stripTags(match[1]))
      .find(Boolean);
    const title = stripTags(titled || '') || stripTags(block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i)?.[1] || '') || fallbackTitle || '';
    if (!title) return;

    // Start at this book's own link: `block` also holds the tail of the one before.
    const own = text.slice(occurrence.index, end);
    // Files listed by name alone often repeat that name as the author.
    const authors = [...new Set(parseAuthors(own))].filter(name => name !== title);
    const details = parseDetails(own);
    const picture = firstAttr(block, 'src');
    const coverUrl = picture ? absolute(picture, baseUrl) : ''; // an empty one would point at the site itself

    results.push({
      source: 'annas-archive',
      md5,
      title: title.replace(/\.(epub|cbr|cbz)$/i, ''), // many comics are listed by file name
      authors,
      year: details.year,
      language: stripTags(block.match(/<span[^>]*class=["'][^"']*language[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || ''),
      size: details.size,
      format: details.format || parseFormat(block) || 'epub',
      coverUrl,
      sourceUrl: absolute(`/md5/${md5}`, baseUrl),
    });
  });

  return results;
}

export function parseLibgenResults(html, baseUrl = 'https://libgen.li') {
  const rows = [...String(html).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(match => match[1]);
  const results = [];
  const seen = new Set();

  for (const row of rows) {
    const md5 = row.match(/ads\.php\?md5=([a-f0-9]{32})/i)?.[1]?.toLowerCase();
    if (!md5 || seen.has(md5)) continue;
    const edition = row.match(/edition\.php\?id=\d+/i);
    const anchorOpen = edition ? row.lastIndexOf('<a', edition.index) : -1;
    const anchorClose = edition ? row.indexOf('>', edition.index) : -1;
    const anchorEnd = anchorClose >= 0 ? row.indexOf('</a>', anchorClose) : -1;
    const title = anchorEnd >= 0 ? stripTags(row.slice(anchorClose + 1, anchorEnd)) : '';
    if (!title) continue;
    seen.add(md5);

    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(match => match[1]);
    const set = (index) => (cells[index] ? stripTags(cells[index]) : '');
    const format = parseFormat(set(7)) || parseFormat(row);

    results.push({
      source: 'libgen',
      md5,
      title,
      authors: set(1).split(/\s*;\s*/).map(value => value.trim()).filter(Boolean),
      publisher: set(2),
      year: parseYear(set(3)),
      language: set(4),
      pages: set(5),
      size: parseSize(set(6)),
      format,
      coverUrl: '',
      sourceUrl: absolute(`/ads.php?md5=${md5}`, baseUrl),
    });
  }

  return results;
}

const AA_PATH = /^\/(search|md5|account|login|donate|faq|blog|datasets|torrents|scidb|activity|codes|copyright|security|llm|isbn-visualization|random-file)(\/|$)/i;

export function parsePartnerLinks(html, baseUrl) {
  const links = [];
  const baseHost = new URL(baseUrl).hostname;
  for (const match of String(html).matchAll(/href=["']([^"'#]+)["']/gi)) {
    const url = absolute(match[1], baseUrl);
    if (!/^https?:/i.test(url)) continue;
    const parsed = new URL(url);
    const sameHost = parsed.hostname === baseHost || /annas-archive\./i.test(parsed.hostname);
    if (sameHost && AA_PATH.test(parsed.pathname)) continue;
    if (sameHost && /\.(js|css|png|ico|xml|manifest)$/i.test(parsed.pathname)) continue;
    if (!links.includes(url)) links.push(url);
  }
  return links;
}
