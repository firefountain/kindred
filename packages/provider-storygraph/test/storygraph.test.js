import assert from 'node:assert/strict';
import test from 'node:test';
import { createStoryGraphProvider, toMetadataCandidate, cleanCookie, isChallenge, isSignedIn, bestResult } from '../src/index.js';
import { parseBookHtml, parseSearchHtml, parseInsights, parseWarnings, parseSimilarHtml, parseStats } from '../src/parse.js';

const ID = '22cb5e31-7e62-4d6a-a11e-9c6d7c8016e2';

// Shaped like a live StoryGraph book page (December 2026): no JSON-LD, the
// edition details as "Label: value" lines, teal genre and pink mood chips,
// and the whole description only inside the "Show More" handler.
const BOOK = `<html><head><title>The Rising: Author&#39;s Preferred Edition by Brian Keene | The StoryGraph</title>
<meta property="og:description" content="The classic that helped...">
<meta property="og:image" content="https://cdn.test/rising.jpg"></head><body>
<div class="book-title-author-and-series">
<p class="font-semibold"><a href="/series/121452">The Rising</a> <a href="/series/121452">#1</a></p>
<h3 class="font-semibold text-2xl md:w-11/12 inline items-center"> The Rising: Author&#39;s Preferred Edition </h3>
<p><a class="hover:text-cyan-700" href="/authors/a8002225">Brian Keene</a></p></div>
<p class='text-sm'><span class="toggle-edition-info-link" data-book-id=${ID}>344 pages</span></p>
<div class="hidden edition-info">
<p class="text-sm"><span class="font-semibold">ISBN/UID:</span> 9781621050926</p>
<p class="text-sm"><span class="font-semibold">Language:</span> English</p>
<p class="text-sm"><span class="font-semibold">Publisher:</span> Deadite Press</p>
<p class="text-sm"><span class="font-semibold">Edition Pub Date:</span> 01 Jun 2013</p></div>
<div class="book-page-tag-section relative" data-book-id=${ID}>
<span class="inline-block text-teal-700 dark:text-teal-200">fiction</span>
<span class="inline-block text-teal-700 dark:text-teal-200">horror</span>
<span class="inline-block text-pink-500 dark:text-pink-200">dark</span>
<span class="inline-block text-pink-500 dark:text-pink-200">fast-paced</span>
<div class="inline dark:hidden"><svg></svg></div></div>
<h4 class="section-heading">Description</h4><p class="trix-content mt-3">The classic that helped...</p>
<script>$('.read-more-btn').on('click', function(e) { e.preventDefault() $(this).parent().parent().html('<h4 class="section-heading">Description</h4><div class="trix-content mt-3"><div>The classic. <\\/div><div>Since it\\'s 2003 debut, it&#39;s been loved.<\\/div></div>') })</script>
</body></html>`;

const LEGACY_BOOK = `<html><head>
<script type="application/ld+json">${JSON.stringify({
  '@type': 'Book', name: 'Dune', author: [{ name: 'Frank Herbert' }],
  description: 'A desert planet.', image: 'https://cdn.test/dune.jpg',
  aggregateRating: { ratingValue: 4.27 }, isbn: '9780307351937', numberOfPages: 412,
})}</script></head><body>
<a href="/genres/science-fiction">Science fiction</a>
</body></html>`;

const SEARCH = `<html><body>
<a href="/books/0385c0cd-3efa-4037-8635-a9f4a4386942">Dune Messiah</a>
<a href="/books/1111c0cd-3efa-4037-8635-a9f4a4386942">Dune</a>
<a href="/books/0385c0cd-3efa-4037-8635-a9f4a4386942">Dune duplicate</a>
</body></html>`;

const pane = (id, title, author) => `<div class="max-w-3xl book-pane break-words" id="book_${id}" data-book-id=${id}>
<div class="book-cover"><a href="/books/${id}"><img alt="${title}" src="https://cdn.test/${title}.jpg" /></a></div>
<div class="book-title-author-and-series"><h3 class="font-semibold text-xl"><span></span><a href="/books/${id}">${title}</a>
<p><a class="hover:text-cyan-700" href="/authors/x">${author}</a></p></div>
<span class="toggle-edition-info-link">230 pages<span> • </span>1980</span>
<p class="text-xs"><span class="font-semibold">Original Pub Year:</span> 1980</p>
<div class="book-pane-tag-section my-2"><div class="hidden md:block md:mt-2">
<span class="inline-block text-xs text-teal-700">horror</span>
<span class="inline-block text-xs text-pink-500">dark</span>
<span class="inline-block text-xs text-pink-500">tense</span>
<span class="inline-block text-xs text-pink-500">medium-paced</span>
<div class="inline dark:hidden"></div></div></div>`;

const SIMILAR = `<turbo-frame id="similar_books_list"><div class="search-results-books">
${pane('f576dab9-6aa1-4a12-ae0b-34aaf63cc5fc', 'The Mist', 'Stephen King')}
${pane('f576dab9-6aa1-4a12-ae0b-34aaf63cc5fc', 'The Mist', 'Stephen King')}
${pane('85a78443-f5c4-4e12-b834-412e0a36ebc7', 'American Rapture', 'CJ Leede')}
</div></turbo-frame>`;

test('cleans pasted cookie strings', () => {
  assert.equal(cleanCookie('Cookie: a=1;\n b=2'), 'a=1; b=2');
});

test('detects a Cloudflare challenge and a signed-in page', () => {
  assert.equal(isChallenge('<title>Just a moment...</title>'), true);
  assert.equal(isChallenge('<title>Just a moment</title><a href="/books/x">'), false);
  assert.equal(isSignedIn('<a href="/users/sign_out">Sign out</a>'), true);
  assert.equal(isSignedIn('<a href="/users/sign_in">Sign in</a>'), false);
});

test('reads a live-style book page', () => {
  const book = parseBookHtml(BOOK);
  assert.equal(book.title, "The Rising: Author's Preferred Edition");
  assert.deepEqual(book.authors, ['Brian Keene']);
  assert.equal(book.description, "The classic.\n\nSince it's 2003 debut, it's been loved.");
  assert.deepEqual(book.tags, ['Fiction', 'Horror']);
  assert.deepEqual(book.moods, ['dark']);
  assert.equal(book.pace, 'fast');
  assert.equal(book.isbn, '9781621050926');
  assert.equal(book.pages, 344);
  assert.equal(book.publisher, 'Deadite Press');
  assert.equal(book.language, 'en');
  assert.equal(book.series, 'The Rising');
  assert.equal(book.seriesIndex, 1);
  assert.equal(book.coverUrl, 'https://cdn.test/rising.jpg');
});

test('still reads JSON-LD when a page has it', () => {
  const book = parseBookHtml(LEGACY_BOOK);
  assert.equal(book.title, 'Dune');
  assert.equal(book.rating, 4.27);
  assert.equal(book.pages, 412);
  assert.deepEqual(book.tags, ['Science Fiction']);
});

test('parses and dedupes search results, and picks the closest title', () => {
  const results = parseSearchHtml(SEARCH);
  assert.equal(results.length, 2);
  assert.equal(bestResult(results, 'Dune').title, 'Dune');
  assert.equal(bestResult(results, 'Something else').title, 'Dune Messiah');
});

test('reads similar books once each', () => {
  const books = parseSimilarHtml(SIMILAR);
  assert.equal(books.length, 2);
  assert.deepEqual(books[0], {
    id: 'f576dab9-6aa1-4a12-ae0b-34aaf63cc5fc', title: 'The Mist', authors: ['Stephen King'],
    coverUrl: 'https://cdn.test/The Mist.jpg', pages: 230, isbn: '', format: '', year: 1980,
    tags: ['Horror'], moods: ['dark', 'tense'], pace: 'medium',
  });
});

test('sends cookies and the browser user agent, and maps a lookup to a candidate', async () => {
  const sent = [];
  const provider = createStoryGraphProvider({
    cookies: 'Cookie: cf_clearance=abc; session=def',
    userAgent: 'Real Chrome',
    fetchImpl: async (url, init) => {
      sent.push(init.headers);
      const body = String(url).includes('/browse') ? `<a href="/books/${ID}">The Rising</a>` : String(url).endsWith(ID) ? BOOK : '';
      return { ok: true, status: 200, async text() { return body; } };
    },
  });
  const found = await provider.lookup('The Rising Brian Keene', 'The Rising');
  assert.match(sent[0].Cookie, /cf_clearance=abc/);
  assert.equal(sent[0]['User-Agent'], 'Real Chrome');
  const candidate = toMetadataCandidate(found);
  assert.equal(candidate.source, 'StoryGraph');
  assert.equal(candidate.storygraphId, ID);
  assert.equal(candidate.storygraphUrl, `https://app.thestorygraph.com/books/${ID}`);
  assert.deepEqual(candidate.tags, ['Horror'], 'leaves out "Fiction"');
  assert.equal(candidate.series, 'The Rising');
});

test('raises on a challenge page, and check() reports it', async () => {
  const provider = createStoryGraphProvider({
    cookies: 'cf_clearance=old',
    fetchImpl: async () => ({ ok: false, status: 403, async text() { return '<title>Just a moment...</title>'; } }),
  });
  await assert.rejects(() => provider.search('dune'), /sign in again/);
  assert.deepEqual(await provider.check(), { ok: false, signedIn: false, error: 'StoryGraph needs you to sign in again (Cloudflare challenge)', code: 'challenge' });
});

// Shaped like the community_reviews frame: each bar has its number twice.
const bar = (values, labels) => values.map((value, index) => `<span aria-hidden="true">${value}%</span><span class="sr-only">${value}% of readers chose ${labels[index]}</span>`).join('');
const REVIEWS = `<html><body><h2>Community reviews</h2><div>4.24 based on 90,528 reviews</div>
<h3>Moods</h3><p>dark : 85% tense : 62% challenging : 53%</p>
<p>Pace</p>${bar([33, 33, 34], ['fast', 'medium', 'slow'])}
<p>Plot or character driven?</p>${bar([13, 61, 25], ['plot', 'a mix', 'character'])}
<p>Strong character development?</p>${bar([72, 18, 9], ['yes', 'complicated', 'no'])}
<p>Loveable characters?</p>${bar([50, 40, 8], ['yes', 'complicated', 'no'])}
<p>Diverse cast of characters?</p>${bar([98, 1, 1], ['yes', 'complicated', 'no'])}
<p>Flaws of characters a main focus?</p>${bar([33, 30, 34], ['yes', 'complicated', 'no'])}
</body></html>`;

const chip = (name, count) => `<div class='text-xs'><a href="/book_reviews/${ID}/content_warning/1">${name} (${count})</a></div>`;
const WARNINGS = `<p>Author-approved</p><p>No warnings yet</p><p class="font-semibold mt-6 mb-4">User-submitted</p>
<div class="standard-pane"><p class="my-2 font-semibold">Graphic</p>${chip('Rape', 6)}${chip('Violence', 5)}
<p class="my-2 font-semibold">Moderate</p>${chip('Addiction', 1)}${chip('Rape', 1)}
<p class="my-2 font-semibold">Minor</p>${chip('Cannibalism', 1)}</div>`;

test('reads moods, pace and character stats, even with equal neighbours', () => {
  const insights = parseInsights(REVIEWS, WARNINGS);
  assert.equal(insights.rating, 4.24);
  assert.equal(insights.reviews, 90528);
  assert.equal(insights.moods.dark, 85);
  assert.deepEqual(insights.pace, { fast: 33, medium: 33, slow: 34 });
  assert.deepEqual(insights.diverse, { yes: 98, complicated: 1, no: 1 });
});

test('reads every content warning with its count under its own severity', () => {
  assert.deepEqual(parseWarnings(WARNINGS), {
    graphic: [{ name: 'Rape', count: 6 }, { name: 'Violence', count: 5 }],
    moderate: [{ name: 'Addiction', count: 1 }, { name: 'Rape', count: 1 }],
    minor: [{ name: 'Cannibalism', count: 1 }],
  });
});

test('reads stats charts once each, and series numbers from book panes', () => {
  const chart = (id, data, dark = '') => `<script>(function() { var createChart = function() { new Chartkick["PieChart"]("chart-${id}", ${JSON.stringify(data)}, {${dark}"library":{"accessibility":{"description":"Pie chart showing moods of books read in 2026. The data are as follows: ."}}}); }; })();</script>`;
  const stats = parseStats(`${chart(1, [['dark', 3], ['funny', 1]])}${chart(2, [['dark', 3]], '"colors":[],')}<p>Current streak</p><p>4</p><p>Longest streak</p><p>9</p>`);
  assert.equal(stats.charts.length, 1);
  assert.equal(stats.charts[0].title, 'moods · 2026');
  assert.deepEqual(stats.charts[0].data, [['dark', 3], ['funny', 1]]);
  assert.deepEqual(stats.streak, { current: 4, longest: 9 });
  const pane = `<div class="book-pane break-words" id="book_22cb5e31-7e62-4d6a-a11e-9c6d7c8016e2"><p><a href="/series/121452">The Rising</a> <a href="/series/121452">#2</a></p><h3><a href="/books/22cb5e31-7e62-4d6a-a11e-9c6d7c8016e2">City of the Dead</a></h3><a href="/authors/x">Brian Keene</a></div>`;
  const [book] = parseSimilarHtml(pane);
  assert.equal(book.series, 'The Rising');
  assert.equal(book.seriesIndex, 2);
  assert.equal(book.seriesId, '121452');
});

test('reads the reading goal', async () => {
  const { parseChallenge } = await import('../src/parse.js');
  assert.deepEqual(parseChallenge('<p>You have read <a>3 books</a> this year.</p>'), { read: 3, goal: null, ahead: null, onTrack: false });
  assert.deepEqual(parseChallenge('<p>3/30 books</p><p>2 books ahead</p>'), { read: 3, goal: 30, ahead: 2, onTrack: false });
});
