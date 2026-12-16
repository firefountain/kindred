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

function textOf(html = '') {
  return decode(String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n'))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function percentTriplet(block) {
  const values = [];
  for (const match of block.matchAll(/(\d{1,3})%/g)) {
    const value = Number(match[1]);
    if (values.at(-1) !== value) values.push(value);
    if (values.length === 3) break;
  }
  return values.length === 3 ? values : null;
}

function section(text, start, ends) {
  const from = text.search(start);
  if (from < 0) return '';
  const rest = text.slice(from);
  let end = rest.length;
  for (const marker of ends) {
    const at = rest.search(marker);
    if (at > 0 && at < end) end = at;
  }
  return rest.slice(0, end);
}

function severitySlices(text = '') {
  return {
    graphic: text.split(/\bModerate\b/i)[0] || '',
    moderate: text.split(/\bModerate\b/i)[1]?.split(/\bMinor\b/i)[0] || '',
    minor: text.split(/\bMinor\b/i)[1]?.split(/View all/i)[0] || '',
  };
}

export function parseInsights(reviewsHtml = '', warningsHtml = '', countsHtml = '') {
  const text = textOf(reviewsHtml);
  const rating = Number((reviewsHtml.match(/Book rating:\s*([\d.]+)/) || [])[1])
    || Number((text.match(/(\d\.\d{1,2})\s+based on/i) || [])[1])
    || Number((reviewsHtml.match(/"ratingValue"\s*:\s*"?([\d.]+)/) || [])[1]) || null;
  const reviews = Number((reviewsHtml.match(/based on ([\d,]+) reviews/i) || [])[1]?.replace(/,/g, '')) || null;

  const moodsBlock = section(text, /\bMoods\b/i, [/\bPace\b/i, /Plot or character/i]);
  const moods = {};
  for (const match of moodsBlock.matchAll(/([A-Za-z][A-Za-z /'-]{2,28})\s*:\s*(\d{1,3})%/g)) {
    moods[match[1].trim().toLowerCase()] = Number(match[2]);
  }

  const pace = percentTriplet(section(text, /\bPace\b/i, [/Plot or character/i]));
  const driven = percentTriplet(section(text, /Plot or character driven/i, [/Strong character development/i]));
  const development = percentTriplet(section(text, /Strong character development/i, [/Loveable characters/i]));
  const loveable = percentTriplet(section(text, /Loveable characters/i, [/Diverse cast/i]));
  const diverse = percentTriplet(section(text, /Diverse cast/i, [/Flaws of characters/i]));
  const flaws = percentTriplet(section(text, /Flaws of characters/i, [/Content warnings/i]));

  // Names come from the summary frame; counts from the full warnings page.
  const counts = new Map();
  const countText = textOf(countsHtml);
  for (const match of countText.matchAll(/([A-Z][^\n(]{2,40}?)\s*\((\d+)\)/g)) counts.set(match[1].trim(), Number(match[2]));
  const summary = severitySlices(textOf(warningsHtml));
  const warnings = { graphic: [], moderate: [], minor: [] };
  for (const severity of Object.keys(warnings)) {
    for (const entry of summary[severity].split(/[,\n]/).map(value => value.trim()).filter(Boolean)) {
      if (/^(graphic|moderate|minor)$/i.test(entry) || /submitted by|view summary|expand|collapse|filter menu|show all|view all|content warnings/i.test(entry)) continue;
      const name = entry.replace(new RegExp(`^${severity}\\s+`, 'i'), '').trim();
      if (!name) continue;
      warnings[severity].push({ name, count: counts.get(name) || null });
    }
  }

  return {
    rating,
    reviews,
    moods,
    pace: pace ? { fast: pace[0], medium: pace[1], slow: pace[2] } : null,
    driven: driven ? { plot: driven[0], mixed: driven[1], character: driven[2] } : null,
    development: development ? { yes: development[0], complicated: development[1], no: development[2] } : null,
    loveable: loveable ? { yes: loveable[0], complicated: loveable[1], no: loveable[2] } : null,
    diverse: diverse ? { yes: diverse[0], complicated: diverse[1], no: diverse[2] } : null,
    flaws: flaws ? { yes: flaws[0], complicated: flaws[1], no: flaws[2] } : null,
    warnings,
  };
}

export function parseBookHtml(html, extra = {}) {
  const ld = jsonLd(html);
  let title = stripTags(ld?.name || meta(html, 'og:title') || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
  const linkedAuthors = [...String(html).matchAll(/href=["']\/authors\/[^"']+["'][^>]*>([\s\S]{1,80}?)<\/a>/gi)].map(match => stripTags(match[1])).filter(Boolean);
  let authors = (Array.isArray(ld?.author) ? ld.author : ld?.author ? [ld.author] : [])
    .map(author => stripTags(author?.name || author))
    .filter(Boolean);
  if (!authors.length) authors = [...new Set(linkedAuthors)];
  if (authors.length && / by /i.test(title)) title = title.split(/ by /i)[0].trim();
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
    insights: parseInsights(extra.reviews || '', extra.warnings || '', extra.counts || ''),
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
