function decode(value = '') {
  return String(value)
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
}

export function stripTags(value = '') {
  return decode(String(value).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function jsonLd(html) {
  for (const match of String(html).matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(decode(match[1]));
      for (const node of Array.isArray(data) ? data : [data]) {
        if (node?.['@type'] === 'Book' || node?.['@type'] === 'Audiobook') return node;
      }
    } catch { /* ignore malformed blocks */ }
  }
  return null;
}

function meta(html, name) {
  const match = String(html).match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]+content=["']([^"']*)["']`, 'i'));
  return match ? decode(match[1]) : '';
}

export function parseBookHtml(html) {
  const ld = jsonLd(html);
  const title = stripTags(ld?.name || meta(html, 'og:title') || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
  const authors = (Array.isArray(ld?.author) ? ld.author : ld?.author ? [ld.author] : [])
    .map(author => stripTags(author?.name || author))
    .filter(Boolean);
  const description = stripTags(ld?.description || meta(html, 'og:description') || meta(html, 'description'));
  const coverUrl = ld?.image?.url || ld?.image || meta(html, 'og:image');

  const chips = selector => [...String(html).matchAll(new RegExp(`href=["'][^"']*\\/${selector}\\/[^"']*["'][^>]*>([\\s\\S]{1,80}?)<\\/a>`, 'gi'))]
    .map(match => stripTags(match[1]))
    .filter(Boolean);

  return {
    title,
    authors,
    description,
    coverUrl,
    tags: [...new Set([...chips('genres'), ...chips('moods')])],
    rating: Number(ld?.aggregateRating?.ratingValue) || null,
    isbn: (ld?.isbn || '').toString().replace(/[^0-9X]/gi, ''),
    pages: Number(ld?.numberOfPages) || null,
  };
}

export function parseSearchHtml(html) {
  const results = [];
  const seen = new Set();
  const pattern = /<a[^>]+href=["']\/books\/([a-f0-9-]{36})["'][^>]*>([\s\S]{1,200}?)<\/a>/gi;
  for (const match of String(html).matchAll(pattern)) {
    const id = match[1];
    if (seen.has(id)) continue;
    const title = stripTags(match[2]);
    if (!title) continue;
    seen.add(id);
    results.push({ id, title });
  }
  return results;
}
