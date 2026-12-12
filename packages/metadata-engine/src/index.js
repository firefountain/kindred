import {
  DEFAULT_PROVIDER_PRIORITY,
  normalizeMetadata,
  toIsbn13,
} from '@kindred/metadata-core';

/** Records scoring below this against a titled/ISBN'd anchor are discarded. */
export const MIN_MATCH_SCORE = 0.5;

const SCALAR_FIELDS = [
  'title',
  'subtitle',
  'series',
  'seriesIndex',
  'publisher',
  'language',
  'isbn',
  'asin',
  'description',
];

const ARRAY_FIELDS = [
  'authors',
  'tags',
  'collections',
];

function clean(value) {
  return typeof value === 'string' ? value.trim() : value;
}

function tokenSet(value) {
  return new Set(
    String(value ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean),
  );
}

function jaccard(left, right) {
  if (!left.size || !right.size) return 0;
  let intersection = 0;
  for (const token of left) if (right.has(token)) intersection += 1;
  return intersection / (left.size + right.size - intersection);
}

function titleSimilarity(left, right) {
  const a = tokenSet(left);
  const b = tokenSet(right);
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  // A title fully contained in the other ("World War Z" vs "World War Z: An
  // Oral History") is a strong but not perfect match; an exact title still
  // outranks it.
  const containment = intersection === Math.min(a.size, b.size) ? 0.8 : 0;
  return Math.max(jaccard(a, b), containment);
}

function compareRecords(anchor = {}, candidate = {}) {
  const a = normalizeMetadata(anchor);
  const c = normalizeMetadata(candidate.metadata ?? candidate);

  // Compare ISBNs in ISBN-13 form so the ISBN-10 and ISBN-13 of the same
  // edition are recognised as identical.
  const aIsbn = toIsbn13(a.isbn);
  const cIsbn = toIsbn13(c.isbn);
  // The provider chose another edition of the very work this ISBN belongs to.
  if (aIsbn && aIsbn === toIsbn13(candidate.sameWorkIsbn)) return { score: 1, comparable: true };
  if (aIsbn && cIsbn) return { score: aIsbn === cIsbn ? 1 : 0, comparable: true };
  if (a.asin && c.asin && a.asin === c.asin) return { score: 1, comparable: true };

  // Both must fit: another book by this author, or another author's book with
  // this title, is a different book however well the other half matches.
  let total = 0;
  let signals = 0;
  if (a.title && c.title) {
    const similarity = titleSimilarity(a.title, c.title);
    if (similarity < 0.5) return { score: 0, comparable: true };
    total += similarity; signals += 1;
  }
  const aAuthors = tokenSet((a.authors || []).join(' '));
  const cAuthors = tokenSet((c.authors || []).join(' '));
  if (aAuthors.size && cAuthors.size) {
    const similarity = jaccard(aAuthors, cAuthors);
    if (!similarity) return { score: 0, comparable: true };
    total += similarity; signals += 1;
  }

  return { score: signals ? total / signals : 0, comparable: signals > 0 };
}

/**
 * Score how well a provider record matches a known anchor (the book being
 * searched for / enriched). A shared ISBN is definitive (ISBN-10 and ISBN-13
 * forms are equivalent); otherwise we blend normalized title and author token
 * overlap over the signals both sides carry. Returns 0..1.
 */
export function matchScore(anchor = {}, candidate = {}) {
  return compareRecords(anchor, candidate).score;
}

/**
 * Collapse a flat list of provider records to a single best-matching record
 * per provider, measured against the anchor. This prevents a provider that
 * returns many unrelated search hits from contributing fields drawn from
 * different books ("Frankenstein" resolution). When the anchor has a title or
 * ISBN, records scoring below `minScore` (default MIN_MATCH_SCORE) are
 * dropped entirely, so a provider whose only hit is a different book
 * contributes nothing. Records sharing no comparable signal with the anchor
 * are kept (the provider matched on something we cannot check). When the
 * anchor carries no identity (empty query), falls back to the
 * highest-confidence record per provider so nothing is silently dropped.
 */
export function selectBestPerProvider(records = [], anchor = {}, options = {}) {
  const normalizedAnchor = normalizeMetadata(anchor);
  const enforceThreshold = Boolean(normalizedAnchor.title || normalizedAnchor.isbn);
  const minScore = options.minScore ?? MIN_MATCH_SCORE;
  const byProvider = new Map();
  for (const record of records) {
    const providerId = record.providerId || record.source || 'unknown';
    const { score, comparable } = compareRecords(anchor, record);
    if (enforceThreshold && comparable && score < minScore) continue;
    const confidence = Number(record.confidence ?? 0.5);
    const previous = byProvider.get(providerId);
    if (
      !previous ||
      score > previous.score ||
      (score === previous.score && confidence > previous.confidence)
    ) {
      byProvider.set(providerId, { record, score, confidence });
    }
  }
  return [...byProvider.values()].map(entry => entry.record);
}

function present(value) {
  if (value == null || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

function clamp(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(1, number));
}

function providerWeight(source, priorities) {
  return priorities[source] ?? priorities.unknown ?? 0;
}

function candidateScore(candidate, priorities) {
  const source = candidate.source || 'unknown';
  const manualBonus = source === 'manual' ? 100000 : 0;
  return manualBonus
    + providerWeight(source, priorities) * 100
    + clamp(candidate.confidence) * 100;
}

function normalizeCandidate(candidate, field) {
  return {
    field,
    value: candidate.value,
    source: candidate.source || 'unknown',
    confidence: clamp(candidate.confidence ?? 0.5),
    providerRecordId: candidate.providerRecordId || null,
    evidence: candidate.evidence || [],
  };
}

export function metadataCandidates(record, options = {}) {
  const source = options.source || record.providerId || record.source || 'unknown';
  const confidence = options.confidence ?? record.confidence ?? 0.5;
  const metadata = normalizeMetadata(record.metadata ?? record);
  const candidates = [];

  for (const field of [...SCALAR_FIELDS, ...ARRAY_FIELDS, 'cover']) {
    if (!present(metadata[field])) continue;
    candidates.push(normalizeCandidate({
      field,
      value: metadata[field],
      source,
      confidence,
      providerRecordId: record.id || null,
      evidence: record.evidence?.[field] || [],
    }, field));
  }

  for (const [key, value] of Object.entries(metadata.identifiers || {})) {
    if (!present(value)) continue;
    candidates.push(normalizeCandidate({
      field: `identifiers.${key}`,
      value,
      source,
      confidence,
      providerRecordId: record.id || null,
      evidence: record.evidence?.[`identifiers.${key}`] || [],
    }, `identifiers.${key}`));
  }

  return candidates;
}

function chooseWinner(candidates, priorities) {
  return [...candidates].sort((left, right) => {
    const scoreDelta = candidateScore(right, priorities) - candidateScore(left, priorities);
    if (scoreDelta) return scoreDelta;

    const sourceDelta = String(left.source).localeCompare(String(right.source));
    if (sourceDelta) return sourceDelta;

    return JSON.stringify(left.value).localeCompare(JSON.stringify(right.value));
  })[0] || null;
}

// ISBN-10 and ISBN-13 of the same edition are not a conflict.
function conflictKey(field, value) {
  if (field === 'isbn' || field === 'identifiers.isbn') {
    return toIsbn13(value) || JSON.stringify(value);
  }
  return JSON.stringify(value);
}

function dedupe(values) {
  // "Science Fiction" and "Science fiction" are one tag; the first spelling wins.
  const seen = new Map();
  for (const value of values.map(value => String(value).trim()).filter(Boolean)) {
    if (!seen.has(value.toLowerCase())) seen.set(value.toLowerCase(), value);
  }
  return [...seen.values()];
}

export function rankCoverCandidates(covers = [], options = {}) {
  const priorities = {
    ...DEFAULT_PROVIDER_PRIORITY,
    ...(options.priorities || {}),
  };

  return covers
    .filter(cover => cover && (cover.url || cover.bytes))
    .map(cover => {
      const width = Number(cover.width) || 0;
      const height = Number(cover.height) || 0;
      const area = width * height;
      const aspect = width && height ? width / height : 0;
      const aspectPenalty = aspect ? Math.abs(aspect - (2 / 3)) * 500 : 0;
      const source = cover.source || 'unknown';
      const score = providerWeight(source, priorities) * 100
        + clamp(cover.confidence ?? 0.5) * 100
        + Math.min(area / 1000, 5000)
        - aspectPenalty;

      return { ...cover, score };
    })
    .sort((left, right) => right.score - left.score);
}

export function resolveMetadata(records = [], options = {}) {
  const priorities = {
    ...DEFAULT_PROVIDER_PRIORITY,
    ...(options.priorities || {}),
  };

  const allCandidates = records.flatMap(record => metadataCandidates(record));
  const grouped = new Map();

  for (const candidate of allCandidates) {
    const list = grouped.get(candidate.field) || [];
    list.push(candidate);
    grouped.set(candidate.field, list);
  }

  const output = normalizeMetadata({});
  const provenance = {};
  const decisions = [];
  const conflicts = [];

  for (const field of SCALAR_FIELDS) {
    const candidates = grouped.get(field) || [];
    if (!candidates.length) continue;

    const winner = chooseWinner(candidates, priorities);
    output[field] = clean(winner.value);
    provenance[field] = {
      source: winner.source,
      confidence: winner.confidence,
      providerRecordId: winner.providerRecordId,
    };

    decisions.push({
      field,
      winner,
      rejected: candidates.filter(candidate => candidate !== winner),
      reason: winner.source === 'manual'
        ? 'manual-value-protected'
        : 'highest-weighted-confidence',
    });

    const distinct = [...new Set(candidates.map(candidate => conflictKey(field, candidate.value)))];
    if (distinct.length > 1 && ['isbn', 'asin'].includes(field)) {
      conflicts.push({
        field,
        values: candidates.map(candidate => ({
          value: candidate.value,
          source: candidate.source,
          confidence: candidate.confidence,
        })),
      });
    }
  }

  for (const field of ARRAY_FIELDS) {
    const candidates = grouped.get(field) || [];
    if (!candidates.length) continue;

    const winner = chooseWinner(candidates, priorities);

    if (field === 'tags' || field === 'collections') {
      output[field] = dedupe(candidates.flatMap(candidate => candidate.value));
      provenance[field] = {
        source: 'merged',
        confidence: Math.max(...candidates.map(candidate => candidate.confidence)),
        sources: dedupe(candidates.map(candidate => candidate.source)),
      };
      decisions.push({
        field,
        winner: {
          value: output[field],
          source: 'merged',
          confidence: provenance[field].confidence,
        },
        rejected: [],
        reason: 'merged-unique-values',
      });
    } else {
      output[field] = winner.value;
      provenance[field] = {
        source: winner.source,
        confidence: winner.confidence,
        providerRecordId: winner.providerRecordId,
      };
      decisions.push({
        field,
        winner,
        rejected: candidates.filter(candidate => candidate !== winner),
        reason: winner.source === 'manual'
          ? 'manual-value-protected'
          : 'highest-weighted-confidence',
      });
    }
  }

  const identifiers = {};
  for (const [field, candidates] of grouped.entries()) {
    if (!field.startsWith('identifiers.')) continue;
    const key = field.slice('identifiers.'.length);
    const winner = chooseWinner(candidates, priorities);
    identifiers[key] = winner.value;
    provenance[field] = {
      source: winner.source,
      confidence: winner.confidence,
      providerRecordId: winner.providerRecordId,
    };
    decisions.push({
      field,
      winner,
      rejected: candidates.filter(candidate => candidate !== winner),
      reason: winner.source === 'manual'
        ? 'manual-value-protected'
        : 'highest-weighted-confidence',
    });

    const distinct = [...new Set(candidates.map(candidate => conflictKey(field, candidate.value)))];
    if (distinct.length > 1) {
      conflicts.push({
        field,
        values: candidates.map(candidate => ({
          value: candidate.value,
          source: candidate.source,
          confidence: candidate.confidence,
        })),
      });
    }
  }
  output.identifiers = identifiers;

  const coverCandidates = records.flatMap(record => {
    const metadata = normalizeMetadata(record.metadata ?? record);
    if (!metadata.cover) return [];
    return [{
      ...metadata.cover,
      source: record.providerId || record.source || 'unknown',
      confidence: record.confidence ?? 0.5,
    }];
  });
  const rankedCovers = rankCoverCandidates(coverCandidates, { priorities });
  output.cover = rankedCovers[0] || null;

  if (rankedCovers.length) {
    provenance.cover = {
      source: rankedCovers[0].source,
      confidence: clamp(rankedCovers[0].confidence),
      score: rankedCovers[0].score,
    };
    decisions.push({
      field: 'cover',
      winner: rankedCovers[0],
      rejected: rankedCovers.slice(1),
      reason: 'highest-cover-quality-score',
    });
  }

  return {
    metadata: normalizeMetadata(output),
    provenance,
    decisions,
    conflicts,
    coverCandidates: rankedCovers,
  };
}
