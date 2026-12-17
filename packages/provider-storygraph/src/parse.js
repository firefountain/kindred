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
  // Each bar carries "71%" plus a screen-reader line "71% of readers chose fast",
  // so the plain numbers come in pairs. Prefer the sentences.
  const spoken = [...block.matchAll(/(\d{1,3})% of readers chose/gi)].map(match => Number(match[1]));
  if (spoken.length >= 3) return spoken.slice(0, 3);
  const values = [...block.matchAll(/(\d{1,3})%/g)].map(match => Number(match[1]));
  return values.length >= 3 ? values.slice(0, 3) : null;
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

export function parseInsights(reviewsHtml = '', warningsHtml = '') {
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

  const warnings = parseWarnings(warningsHtml);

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

/**
 * The full content warnings page lists every warning under its severity with a
 * count, e.g. "Violence (5)". The same name can appear under more than one
 * severity, so counts are read per severity, never by name alone.
 */
export function parseWarnings(html = '') {
  const warnings = { graphic: [], moderate: [], minor: [] };
  const body = String(html);
  const from = body.search(/User-submitted/i);
  const pattern = /<p[^>]*>\s*(Graphic|Moderate|Minor)\s*<\/p>|<a[^>]+\/content_warning\/\d+["'][^>]*>([\s\S]{1,80}?)<\/a>/gi;
  let severity = null;
  for (const match of body.slice(from < 0 ? 0 : from).matchAll(pattern)) {
    if (match[1]) { severity = match[1].toLowerCase(); continue; }
    if (!severity) continue;
    const label = stripTags(match[2]);
    const named = label.match(/^(.+?)\s*\((\d+)\)$/);
    const name = (named ? named[1] : label).trim();
    if (name && !warnings[severity].some(entry => entry.name === name)) {
      warnings[severity].push({ name, count: named ? Number(named[2]) : null });
    }
  }
  return warnings;
}

const LANGUAGES = { english: 'en', spanish: 'es', french: 'fr', german: 'de', italian: 'it', portuguese: 'pt', dutch: 'nl', swedish: 'sv', danish: 'da', norwegian: 'no', finnish: 'fi', polish: 'pl', russian: 'ru', japanese: 'ja', chinese: 'zh', korean: 'ko' };

/** Edition details shown as "Label: value" lines. */
function detail(html, label) {
  const match = String(html).match(new RegExp(`<span[^>]*>\\s*${label}:\\s*</span>([^<]*)<`, 'i'));
  return match ? decode(match[1]).trim() : '';
}

/** The tag chips under the title: teal ones are genres, pink ones moods and pace. */
function chips(html, colour) {
  const match = String(html).match(/book-(?:page|pane)-tag-section[\s\S]*?(?=<div class="inline dark:hidden"|<\/div>)/i);
  if (!match) return [];
  const pattern = new RegExp(`<span[^>]*text-${colour}-[^>]*>([^<]{1,60})</span>`, 'gi');
  return [...new Set([...match[0].matchAll(pattern)].map(chip => decode(chip[1]).trim()).filter(Boolean))];
}

/** The page shows a cut description; the whole one sits in the "Show more" handler. */
function fullDescription(html) {
  const match = String(html).match(/\.html\('(<h4[^>]*>Description<\\?\/h4>[\s\S]*?)'\)/i);
  if (!match) return '';
  const raw = match[1].replace(/\\'/g, "'").replace(/<\\\//g, '</').replace(/<h4[\s\S]*?<\/h4>/i, '');
  return decode(raw.replace(/<\/(?:div|p)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''))
    .split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n');
}

const titleCase = value => value.replace(/(^|[\s/-])(\p{L})/gu, (_, gap, letter) => gap + letter.toUpperCase());

export function parseBookHtml(html, extra = {}) {
  const ld = jsonLd(html);
  const heading = String(html).match(/<h3[^>]*font-semibold text-2xl[^>]*>([\s\S]*?)<\/h3>/i)?.[1];
  let title = stripTags(ld?.name || heading || meta(html, 'og:title') || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
  title = title.replace(/\s*\|\s*The StoryGraph\s*$/i, '');
  const linkedAuthors = [...String(html).matchAll(/href=["']\/authors\/[^"']+["'][^>]*>([\s\S]{1,80}?)<\/a>/gi)].map(match => stripTags(match[1])).filter(Boolean);
  let authors = (Array.isArray(ld?.author) ? ld.author : ld?.author ? [ld.author] : [])
    .map(author => stripTags(author?.name || author))
    .filter(Boolean);
  if (!authors.length) authors = [...new Set(linkedAuthors)];
  if (authors.length && / by /i.test(title)) title = title.split(/ by /i)[0].trim();
  const description = stripTags(ld?.description || '') || fullDescription(html) || stripTags(meta(html, 'og:description') || meta(html, 'description'));
  const coverUrl = ld?.image?.url || ld?.image || meta(html, 'og:image');

  const legacyChips = selector => [...String(html).matchAll(new RegExp(`href=["'][^"']*\\/${selector}\\/[^"']*["'][^>]*>([\\s\\S]{1,80}?)<\\/a>`, 'gi'))]
    .map(match => stripTags(match[1]))
    .filter(Boolean);
  const genres = [...new Set([...chips(html, 'teal'), ...legacyChips('genres')].map(titleCase))];
  const moodChips = chips(html, 'pink');

  const series = String(html).match(/<a href="\/series\/(\d+)">([^<]+)<\/a>\s*(?:<a href="\/series\/\d+">#([\d.]+)<\/a>)?/i);
  const language = detail(html, 'Language');
  const insights = parseInsights(extra.reviews || '', extra.warnings || '');

  return {
    title,
    authors,
    description,
    coverUrl,
    tags: genres,
    moods: moodChips.filter(chip => !/-paced$/i.test(chip)),
    pace: moodChips.find(chip => /-paced$/i.test(chip))?.replace(/-paced$/i, '') || '',
    rating: Number(ld?.aggregateRating?.ratingValue) || insights.rating || null,
    isbn: String(ld?.isbn || detail(html, 'ISBN/UID')).replace(/[^0-9X]/gi, ''),
    pages: Number(ld?.numberOfPages) || Number(String(html).match(/>(\d+) pages</)?.[1]) || null,
    publisher: detail(html, 'Publisher'),
    language: LANGUAGES[language.toLowerCase()] || '',
    publishedDate: detail(html, 'Edition Pub Date'),
    series: series ? decode(series[2]).trim() : '',
    seriesIndex: series?.[3] ? Number(series[3]) : null,
    seriesId: series?.[1] || '',
    owned: /title="Owned"|aria-label="Remove from owned|>\s*Owned\s*</i.test(html),
    authorIds: [...new Set([...String(html).matchAll(/href="\/authors\/([a-f0-9-]{36})"/gi)].map(match => match[1]))].slice(0, 4),
    favorite: /\/favorites\/remove\//.test(html) || /Remove from favorites/i.test(html),
    insights,
  };
}

/**
 * The list behind "Similar books": one pane per book, with genre and mood
 * chips but no rating. Panes appear twice (desktop and mobile) so ids are deduped.
 */
export function parseSimilarHtml(html) {
  const books = [];
  const seen = new Set();
  const panes = String(html).replace(/<svg[\s\S]*?<\/svg>/gi, '').split(/(?=<div[^>]*\bbook-pane break-words\b)/i).filter(part => /^<div[^>]*\bbook-pane break-words\b/i.test(part));
  for (const pane of panes) {
    const id = pane.match(/^[^>]*?(?:id="book_|data-book-id=["']?)([a-f0-9-]{36})/i)?.[1];
    if (!id || seen.has(id)) continue;
    const title = stripTags(pane.match(/<h3[^>]*>[\s\S]*?<a href="\/books\/[^"]+">([\s\S]*?)<\/a>/i)?.[1] || '');
    if (!title) continue;
    seen.add(id);
    const head = pane.match(/book-title-author-and-series[\s\S]*?<\/div>/i)?.[0] || '';
    const moodChips = chips(pane, 'pink');
    const series = pane.match(/<a href="\/series\/(\d+)">([^<]+)<\/a>\s*(?:<a href="\/series\/\d+">#([\d.]+)<\/a>)?/i);
    books.push({
      id,
      title,
      authors: [...new Set([...head.matchAll(/href="\/authors\/[^"]+"[^>]*>([^<]+)<\/a>/gi)].map(match => decode(match[1]).trim()))],
      coverUrl: pane.match(/<div class="book-cover">[\s\S]*?<img[^>]+src="([^"]+)"/i)?.[1] || '',
      pages: Number(pane.match(/>\s*(\d+)\s*pages\b/)?.[1]) || null,
      isbn: /^(none|not specified)$/i.test(detail(pane, 'ISBN/UID') || '') ? '' : detail(pane, 'ISBN/UID') || '',
      format: detail(pane, 'Format') || '',
      year: Number(detail(pane, 'Original Pub Year')) || null,
      tags: chips(pane, 'teal').map(titleCase),
      moods: moodChips.filter(chip => !/-paced$/i.test(chip)),
      pace: moodChips.find(chip => /-paced$/i.test(chip))?.replace(/-paced$/i, '') || '',
      ...(series ? { seriesId: series[1], series: decode(series[2]).trim(), seriesIndex: series[3] ? Number(series[3]) : null } : {}),
    });
  }
  return books;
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

/**
 * The charts on a StoryGraph stats page. Each is drawn by Chartkick with its
 * data written into the page: [[label, value], ...], named by its
 * accessibility description ("Pie chart showing moods of books read in 2026").
 * The light and dark copies of each chart are deduped.
 */
export function parseStats(html = '') {
  const charts = [];
  const seen = new Set();
  for (const match of String(html).matchAll(/new Chartkick\["(\w+)"\]\("[^"]+",\s*(\[[\s\S]*?\]|\{[\s\S]*?\})\s*,\s*(\{[\s\S]*?\})\);\s*\}/g)) {
    const description = match[3].match(/"description":"([^"]*?)(?:\.\s*The data|")/)?.[1] || '';
    if (match[1] === 'ScatterChart') continue;
    const title = description.replace(/^(Pie|Bar|Column|Line) chart showing /i, '').replace(/\s+/g, ' ').replace(/ of books read in /, ' · ').trim();
    if (!title || seen.has(title)) continue;
    seen.add(title);
    let data = [];
    try { data = JSON.parse(match[2]); } catch { continue; }
    if (!Array.isArray(data)) data = Object.entries(data);
    charts.push({ type: match[1], title, data: data.filter(row => Array.isArray(row) && row.length >= 2).map(([label, value]) => [stripTags(String(label)), Number(value) || 0]) });
  }
  const text = stripTags(html);
  const number = pattern => Number(text.match(pattern)?.[1]) || 0;
  return { charts, streak: { current: number(/Current streak\s+(\d+)/i), longest: number(/Longest streak\s+(\d+)/i) } };
}

/** "You have read 3 books this year", and the goal when one is set ("3/30 books"). */
export function parseChallenge(html = '') {
  const text = stripTags(html);
  const read = Number(text.match(/You have read\s+(\d+)\s+books?/i)?.[1] ?? text.match(/(\d+)\s*\/\s*\d+\s*books?/i)?.[1]) || 0;
  const goal = Number(text.match(/\d+\s*\/\s*(\d+)\s*books?/i)?.[1] || text.match(/goal (?:of|is)\s+(\d+)\s+books?/i)?.[1]) || null;
  const pace = text.match(/(\d+)\s+books?\s+(ahead|behind)/i);
  return { read, goal, ahead: pace ? Number(pace[1]) * (/ahead/i.test(pace[2]) ? 1 : -1) : null, onTrack: /on track/i.test(text) };
}
