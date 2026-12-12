import { normalizeMetadata } from '@kindred/metadata-core';
import { defineMetadataPlugin, politeFetch } from '@kindred/plugin-core';

const API_URL = 'https://www.wikidata.org/w/api.php';
const AUTHOR = 'P50';
const SERIES = 'P179';
const NUMBER = 'P1545';
const EDITION_OF = 'P629';

const plain = value => String(value || '').toLowerCase().replace(/^(the|a|an) /, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const ids = (entity, property) => (entity?.claims?.[property] || []).map(claim => claim.mainsnak?.datavalue?.value?.id).filter(Boolean);
const label = entity => entity?.labels?.en?.value || Object.values(entity?.labels || {})[0]?.value || '';

/** Wikidata: which series a book belongs to, and its number in it. */
export function createWikidataPlugin(options = {}) {
  const transport = politeFetch(options.fetch || globalThis.fetch, options.spacingMs ?? 1500);

  async function search(query = {}, context = {}) {
    const title = String(query.title || '').trim();
    if (!title) return [];
    const ask = async params => {
      const url = new URL(API_URL);
      url.search = new URLSearchParams({ format: 'json', ...params });
      const response = await transport(url, { headers: { Accept: 'application/json', 'User-Agent': options.application || 'Kindred' }, timeoutMs: Number(context.timeoutMs || options.timeoutMs) || undefined });
      if (!response.ok) throw new Error(`Wikidata request failed with status ${response.status}.`);
      return response.json();
    };
    const entities = async (list, props) => (list.length
      ? (await ask({ action: 'wbgetentities', ids: list.slice(0, 50).join('|'), props, languages: 'en' })).entities || {}
      : {});

    const author = [query.authors || query.author || []].flat()[0] || '';
    const found = (await ask({ action: 'query', list: 'search', srlimit: '6', srsearch: `${title} ${author}`.trim() })).query?.search || [];
    const candidates = await entities(found.map(hit => hit.title), 'labels|claims');
    // A written work with this exact name, in a series: the one thing asked of Wikidata.
    // Films have no author, editions point at their work.
    const works = found.map(hit => candidates[hit.title])
      .filter(entity => ids(entity, AUTHOR).length && ids(entity, SERIES).length && !entity.claims[EDITION_OF] && plain(label(entity)) === plain(title));
    const names = await entities([...new Set(works.flatMap(work => [...ids(work, AUTHOR), ...ids(work, SERIES)]))], 'labels');

    return works.map(work => {
      const membership = work.claims[SERIES].find(claim => claim.mainsnak?.datavalue?.value?.id);
      return {
        id: work.id,
        providerId: 'wikidata',
        confidence: 0.8,
        metadata: normalizeMetadata({
          title: label(work),
          authors: ids(work, AUTHOR).map(id => label(names[id])),
          series: label(names[membership.mainsnak.datavalue.value.id]),
          seriesIndex: membership.qualifiers?.[NUMBER]?.[0]?.datavalue?.value ?? null,
          identifiers: { wikidata: work.id },
        }),
      };
    });
  }

  return defineMetadataPlugin({ id: 'wikidata', priority: 590, search });
}
