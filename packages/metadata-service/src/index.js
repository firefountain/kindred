import { cleanLookupTitle, cleanTags, isAudioEdition, plainText, toIsbn13 } from '@kindred/metadata-core';
import { resolveMetadata, selectBestPerProvider } from '@kindred/metadata-engine';
import { createPluginRegistry } from '@kindred/plugin-core';
import { createGoogleBooksPlugin } from '@kindred/provider-google-books';
import { createOpenLibraryPlugin } from '@kindred/provider-open-library';
import { createCrossrefPlugin } from '@kindred/provider-crossref';
import { createLibraryOfCongressPlugin } from '@kindred/provider-library-of-congress';
import { createIsbndbPlugin } from '@kindred/provider-isbndb';
import { createAppleBooksPlugin } from '@kindred/provider-apple-books';
import { createWikidataPlugin } from '@kindred/provider-wikidata';
import { createAnnasMetadataPlugin } from '@kindred/provider-annas-metadata';

export { cleanLookupTitle, plainText, toIsbn13 };
export { createLibraryRecommender, createRecommender } from '@kindred/provider-open-library';

function now() {
  return globalThis.performance?.now?.() ?? Date.now();
}

function duration(startedAt) {
  return Number((now() - startedAt).toFixed(2));
}

function withCleanTags(metadata, limit) {
  return metadata.tags ? { ...metadata, tags: cleanTags(metadata.tags).slice(0, limit) } : metadata;
}

// Tags are merged across records. Apple's few genres say more than a library's
// subject headings, so the headings only count when Apple does not know the book.
function onlyCleanestTags(records) {
  if (!records.some(record => record.providerId === 'appleBooks' && record.metadata.tags?.length)) return records;
  return records.map(record => (record.providerId === 'appleBooks' ? record : { ...record, metadata: { ...record.metadata, tags: [] } }));
}

function normalizeProviderResults(results = []) {
  return results
    .filter(result => result && !isAudioEdition({ publisher: (result.metadata || result).publisher }))
    .map(result => ({
      id: result.id || null,
      providerId: result.providerId || result.source || 'unknown',
      confidence: result.confidence ?? 0.5,
      metadata: withCleanTags(result.metadata || result, 10),
      sameWorkIsbn: result.sameWorkIsbn || '',
      evidence: result.evidence || {},
      raw: result.raw ?? null,
    }));
}

export function createMetadataService(options = {}) {
  const registry = options.registry || createPluginRegistry();

  if (!options.registry) {
    registry.register(createOpenLibraryPlugin({
      ...(options.openLibrary || {}),
      fetch: options.openLibrary?.fetch || options.fetch,
    }));

    registry.register(createGoogleBooksPlugin({
      ...(options.googleBooks || {}),
      fetch: options.googleBooks?.fetch || options.fetch,
    }));

    registry.register(createAppleBooksPlugin({
      ...(options.appleBooks || {}),
      fetch: options.appleBooks?.fetch || options.fetch,
    }));

    registry.register(createWikidataPlugin({
      ...(options.wikidata || {}),
      fetch: options.wikidata?.fetch || options.fetch,
    }));

    registry.register(createCrossrefPlugin({
      ...(options.crossref || {}),
      fetch: options.crossref?.fetch || options.fetch,
    }));

    registry.register(createLibraryOfCongressPlugin({
      ...(options.libraryOfCongress || {}),
      fetch: options.libraryOfCongress?.fetch || options.fetch,
    }));

    // ISBNdb is paid; only register it when an API key is configured so an
    // unkeyed deployment doesn't advertise a provider that returns nothing.
    const isbndbOptions = { ...(options.isbnDb || {}), fetch: options.isbnDb?.fetch || options.fetch };
    if (isbndbOptions.apiKey || process.env.ISBNDB_API_KEY) {
      registry.register(createIsbndbPlugin(isbndbOptions));
    }

    // Anna's metadata is opt-in: it is challenge-gated and slow, so it only
    // joins when the caller explicitly enables it (metadata only, no downloads).
    if (options.annasMetadata) {
      registry.register(createAnnasMetadataPlugin({
        ...(options.annasMetadata === true ? {} : options.annasMetadata),
        fetch: options.annasMetadata?.fetch || options.fetch,
      }));
    }

    for (const id of options.off || []) registry.unregister(id);
  }

  // `remember(providerId, query, ask)` may answer from what was kept earlier.
  const remember = options.remember || ((_id, _query, ask) => ask());

  async function search(input, context = {}) {
    const query = input?.title ? { ...input, title: cleanLookupTitle(input.title, [input.authors || []].flat()) } : input;
    const startedAt = now();
    const providers = registry.list();
    const settled = await Promise.all(
      providers.map(async provider => {
        const providerStartedAt = now();

        try {
          const results = typeof provider.search === 'function'
            ? await (context.fresh ? provider.search(query, context) : remember(provider.id, query, () => provider.search(query, context)))
            : [];

          return {
            providerId: provider.id,
            durationMs: duration(providerStartedAt),
            results: normalizeProviderResults(results),
            error: null,
          };
        } catch (error) {
          return {
            providerId: provider.id,
            durationMs: duration(providerStartedAt),
            results: [],
            error: {
              name: error.name || 'Error',
              message: error.message,
            },
          };
        }
      }),
    );

    const candidates = settled.flatMap(entry => entry.results);
    const errors = settled
      .filter(entry => entry.error)
      .map(entry => ({
        providerId: entry.providerId,
        ...entry.error,
      }));

    // Resolve from each provider's single best match against the query so a
    // provider returning many unrelated hits cannot contribute fields from
    // different books. The full candidate list is still returned for display.
    const anchor = query && typeof query === 'object' ? query : {};
    const resolution = resolveMetadata(selectBestPerProvider(candidates, anchor), {
      priorities: options.priorities,
    });

    return {
      query,
      providers: settled.map(entry => ({
        providerId: entry.providerId,
        durationMs: entry.durationMs,
        resultCount: entry.results.length,
        error: entry.error,
      })),
      candidates,
      errors,
      resolution,
      durationMs: duration(startedAt),
    };
  }

  async function enrich(book, context = {}) {
    const metadata = book?.metadata || book || {};
    const searchResult = await search({
      title: metadata.title,
      authors: metadata.authors,
      isbn: metadata.isbn,
      language: metadata.language,
    }, context);

    // Anchor provider matches to the embedded book, then keep each provider's
    // single best match so holes are filled from the right book, not a blend.
    const records = [
      {
        id: book?.id || 'embedded',
        source: context.baseSource || 'embedded',
        confidence: context.baseConfidence ?? 0.9,
        metadata: withCleanTags(metadata),
      },
      ...onlyCleanestTags(selectBestPerProvider(searchResult.candidates, searchResult.query)),
    ];

    return {
      ...searchResult,
      resolution: resolveMetadata(records, {
        priorities: options.priorities,
      }),
    };
  }

  return {
    registry,
    search,
    enrich,
  };
}
