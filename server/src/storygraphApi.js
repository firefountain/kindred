import express from 'express';
import { MOODS, bestResult } from '@kindred/provider-storygraph';
import { readStoryGraphPrefs, storyGraphPeek, storyGraphProvider, storyGraphSimilar, writeStoryGraphPrefs } from './storygraph.js';

const list = value => String(value || '').split(',').map(entry => entry.trim().toLowerCase()).filter(Boolean);

/** /api/v1/storygraph: shelf fill, two-way sync, taste, discovery. */
export function createStoryGraphRouter({ shelf, store, cache = null }) {
  const router = express.Router();
  const configured = () => Boolean(storyGraphProvider());

  router.get('/status', (_req, res) => res.json({ configured: configured(), ...shelf.status() }));

  router.post('/fill', (req, res) => {
    shelf.fill({ force: req.body?.force === true }).then(() => shelf.sync()).catch(() => {});
    return res.status(202).json(shelf.status());
  });

  router.post('/sync', (_req, res) => {
    shelf.sync().catch(() => {});
    return res.status(202).json(shelf.status());
  });

  // One book, now: used by the book page's "Get from StoryGraph".
  router.post('/items/:libraryId/:itemId', async (req, res) => {
    const item = store.get(req.params.libraryId)?.items?.find(entry => entry.id === req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Book not found' });
    if (!configured()) return res.status(409).json({ error: 'Sign in to StoryGraph in Settings first.' });
    await shelf.fill({ only: [item.id] });
    const updated = store.get(req.params.libraryId).items.find(entry => entry.id === item.id);
    if (!updated.storygraphId) return res.status(404).json({ error: shelf.status().fill.error || 'StoryGraph has no book that matches this title and author.' });
    return res.json({ item: updated });
  });

  router.get('/taste', (_req, res) => {
    const { books, moods, paces } = shelf.taste();
    res.json({ books, moods: moods.slice(0, 8), paces });
  });

  router.get('/for-you', async (_req, res) => {
    if (!configured()) return res.json({ configured: false, books: [] });
    try { return res.json({ configured: true, ...await shelf.forYou({ similar: storyGraphSimilar }) }); }
    catch (error) { return res.status(502).json({ error: error.message }); }
  });

  router.get('/similar/:id', async (req, res) => {
    if (!/^[a-f0-9-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: 'Invalid StoryGraph id' });
    const books = (await shelf.similarFor(req.params.id, { similar: storyGraphSimilar })).slice(0, 12);
    return res.json({ books: books.map(book => ({ id: `sg:${book.id}`, storygraphId: book.id, title: book.title, authors: book.authors, coverUrl: book.coverUrl, url: book.url, why: book.why })) });
  });

  router.get('/moods', async (_req, res) => {
    const sg = storyGraphProvider();
    res.json({ moods: MOODS, paces: ['slow', 'medium', 'fast'], genres: sg ? await sg.genres().catch(() => []) : [] });
  });

  router.get('/discover', async (req, res) => {
    if (!configured()) return res.status(409).json({ error: 'Sign in to StoryGraph in Settings first.' });
    try {
      const page = Math.max(1, Math.min(20, Number(req.query.page) || 1));
      const books = await shelf.discover({ moods: list(req.query.moods), paces: list(req.query.paces), genres: list(req.query.genres), all: req.query.any !== '1', length: String(req.query.length || ''), type: String(req.query.type || ''), skipSeries: req.query.skipSeries === '1', skipToRead: req.query.skipToRead === '1' }, { page, cache });
      return res.json({ books, page });
    } catch (error) { return res.status(502).json({ error: error.message }); }
  });

  const findItem = (libraryId, itemId) => store.get(libraryId)?.items?.find(entry => entry.id === itemId);
  const fail = (res, error, code = 502) => res.status(code).json({ error: error.message });

  router.get('/prefs', (_req, res) => res.json(readStoryGraphPrefs()));
  router.put('/prefs', (req, res) => res.json(writeStoryGraphPrefs(req.body || {})));

  const flat = list => list.map(({ libraryId, item }) => ({ libraryId, ...item }));
  router.get('/up-next', (_req, res) => res.json({ books: flat(shelf.upNext()), toRate: flat(shelf.toRate()), prefs: readStoryGraphPrefs() }));
  router.post('/up-next', (req, res) => {
    const books = shelf.setUpNext(String(req.body?.itemId || ''), req.body?.on !== false);
    shelf.sync().catch(() => {});
    return res.json({ books: books.map(({ libraryId, item }) => ({ libraryId, ...item })) });
  });

  router.get('/preview/:libraryId/:itemId', async (req, res) => {
    const item = findItem(req.params.libraryId, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Book not found' });
    try { return res.json({ preview: await shelf.preview(item) }); } catch (error) { return fail(res, error); }
  });

  router.get('/series-gaps', async (_req, res) => {
    try { return res.json({ series: await shelf.seriesGaps() }); } catch (error) { return fail(res, error); }
  });

  router.get('/stats', async (req, res) => {
    try { return res.json({ stats: await shelf.stats(Number(req.query.year) || 0) }); } catch (error) { return fail(res, error); }
  });

  router.post('/review/:itemId', async (req, res) => {
    const rating = Number(req.body?.rating);
    if (!(rating >= 0.25 && rating <= 5)) return res.status(400).json({ error: 'Pick from a quarter star to five stars.' });
    try { return res.json(await shelf.review(req.params.itemId, { rating: Math.round(rating * 4) / 4, text: String(req.body?.text || '').slice(0, 20000) })); }
    catch (error) { return fail(res, error); }
  });
  router.post('/review/:itemId/skip', (req, res) => { shelf.skipReview(req.params.itemId); return res.json({ ok: true }); });

  const run = fn => async (req, res) => { try { return res.json(await fn(req)); } catch (error) { return fail(res, error, error.message === 'Book not found' ? 404 : 502); } };

  router.get('/notes', run(async req => ({ notes: await shelf.notesFor(String(req.query.ids || '').split(',').filter(Boolean)) })));
  router.get('/stalled', (_req, res) => res.json({ books: flat(shelf.stalled()) }));
  router.post('/hold/:itemId', run(req => shelf.hold(req.params.itemId, String(req.body?.status || ''))));
  router.get('/challenge', run(async () => ({ challenge: await shelf.challenge() })));
  router.post('/challenge', run(async req => ({ challenge: await shelf.setGoal(req.body?.goal) })));
  router.put('/tags/:itemId', run(req => shelf.setMyTags(req.params.itemId, Array.isArray(req.body?.tags) ? req.body.tags : [])));
  router.put('/favorite/:itemId', run(req => shelf.setFavorite(req.params.itemId, req.body?.on !== false)));
  router.get('/authors', run(async () => ({ books: await shelf.fromYourAuthors() })));
  router.get('/popular', run(async () => ({ books: await shelf.popular({ cache }) })));

  router.get('/peek', async (req, res) => res.json({ book: await storyGraphPeek(req.query.q) }));

  // A book found elsewhere (Hardcover): find it on StoryGraph, then add it.
  router.post('/want-book', async (req, res) => {
    const sg = storyGraphProvider();
    if (!sg) return res.status(409).json({ error: 'Sign in to StoryGraph in Settings first.' });
    const title = String(req.body?.title || '').trim().slice(0, 300);
    const author = String(req.body?.author || '').trim().slice(0, 200);
    if (!title) return res.status(400).json({ error: 'Which book is not clear' });
    try {
      const best = bestResult(await sg.search(`${title.split(':')[0]} ${author}`.trim()), title);
      if (!best) return res.status(404).json({ error: 'StoryGraph does not seem to have this book.' });
      return res.json({ id: best.id, ...(await sg.setStatus(best.id, 'to-read')) });
    } catch (error) { return res.status(502).json({ error: error.message }); }
  });

  // Adds a book to your StoryGraph To-Read pile, from the Store.
  router.post('/want/:id', async (req, res) => {
    const sg = storyGraphProvider();
    if (!sg) return res.status(409).json({ error: 'Sign in to StoryGraph in Settings first.' });
    try { return res.json(await sg.setStatus(req.params.id, 'to-read')); }
    catch (error) { return res.status(502).json({ error: error.message }); }
  });

  return router;
}
