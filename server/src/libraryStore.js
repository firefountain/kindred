import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Ids are used as object keys in the state file. Reject anything that could
// address Object.prototype (`__proto__`, `constructor`, ...) or is otherwise
// not a plain identifier.
const RESERVED_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export function isSafeId(value) {
  return typeof value === 'string' && SAFE_ID.test(value) && !RESERVED_IDS.has(value);
}

function own(object, key) {
  return object && typeof key === 'string' && Object.hasOwn(object, key) ? object[key] : undefined;
}

function dictionary(value) {
  // Null-prototype copy: a lookup of `__proto__`/`constructor` can never fall
  // through to Object.prototype.
  const out = Object.create(null);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, entry] of Object.entries(value)) out[key] = entry;
  }
  return out;
}

export function createLibraryStore(dataDir, options = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const stateFile = path.join(dataDir, 'kindred-state.json');
  const log = options.logger || console;

  function emptyState() {
    return { version: 1, activeLibraryId: '', libraries: dictionary(), jobs: dictionary() };
  }

  function quarantineCorruptState(error) {
    const target = `${stateFile}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
      fs.renameSync(stateFile, target);
      log.error(`\n!!! Kindred state file ${stateFile} is unreadable (${error.message}).\n!!! It was moved to ${target} and Kindred is continuing with an EMPTY library state.\n!!! Restore it from that file (or a backup) if this was unexpected.\n`);
    } catch (renameError) {
      // Never fall through to an empty state that a later write would persist
      // over the only copy of the user's data.
      throw new Error(`Kindred state file ${stateFile} is unreadable (${error.message}) and could not be moved aside: ${renameError.message}`);
    }
  }

  function read() {
    if (!fs.existsSync(stateFile)) return emptyState();
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('state is not a JSON object');
    } catch (error) {
      quarantineCorruptState(error);
      return emptyState();
    }
    return {
      ...emptyState(),
      ...parsed,
      activeLibraryId: typeof parsed.activeLibraryId === 'string' ? parsed.activeLibraryId : '',
      libraries: dictionary(parsed.libraries),
      jobs: dictionary(parsed.jobs),
    };
  }

  function write(state) {
    const tmp = `${stateFile}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, JSON.stringify(state, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, stateFile);
    try {
      // Persist the rename itself (best effort; not supported on every platform).
      const dirFd = fs.openSync(path.dirname(stateFile), 'r');
      try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
    } catch { /* directory fsync is optional */ }
  }

  function libraryId(identity = {}) {
    const stable = identity.serialNumber || identity.deviceStoreUuid || identity.deviceUuid
      || `${identity.vendorId || ''}:${identity.productId || ''}:${identity.name || 'kindle'}`;
    return `lib_${crypto.createHash('sha1').update(stable).digest('hex').slice(0, 14)}`;
  }

  function list() {
    const state = read();
    return Object.values(state.libraries)
      .map(({ items, ...library }) => ({ ...library, itemCount: items?.length || 0 }))
      .sort((a, b) => String(b.lastScannedAt || '').localeCompare(String(a.lastScannedAt || '')));
  }

  function get(id) {
    return own(read().libraries, id) || null;
  }

  function active() {
    const state = read();
    return own(state.libraries, state.activeLibraryId) || null;
  }

  function setActive(id) {
    const state = read();
    if (!own(state.libraries, id)) return null;
    state.activeLibraryId = id;
    state.libraries[id].lastOpenedAt = new Date().toISOString();
    write(state);
    return state.libraries[id];
  }

  function normalize(value = '') {
    return String(value).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function normalizePath(value = '') {
    return String(value).replaceAll('\\', '/').replace(/^\/+/, '').replace(/^documents\//i, '').toLowerCase();
  }

  function identityKeys(item = {}) {
    const keys = [];
    if (item.calibreUuid) keys.push(`uuid:${String(item.calibreUuid).toLowerCase()}`);
    if (item.calibrePath) keys.push(`path:${normalizePath(item.calibrePath)}`);
    if (item.relativePath) keys.push(`path:${normalizePath(item.relativePath)}`);
    if (item.asin) keys.push(`asin:${String(item.asin).toUpperCase()}`);
    if (item.isbn) keys.push(`isbn:${String(item.isbn).replace(/[^0-9X]/gi, '').toUpperCase()}`);
    const title = normalize(item.title);
    const author = normalize(item.authors?.[0]);
    if (title) keys.push(`book:${title}:${author}`);
    return [...new Set(keys.filter(Boolean))];
  }

  function mergeScannedItem(fresh, saved) {
    if (!saved) return fresh;
    const merged = {
      ...fresh,
      ...saved,
      // Device facts must always come from the fresh scan.
      id: fresh.id,
      mtpHandle: fresh.mtpHandle,
      storageId: fresh.storageId,
      fileName: fresh.fileName,
      relativePath: fresh.relativePath,
      format: fresh.format,
      size: fresh.size,
      modifiedAt: fresh.modifiedAt,
      sourceKind: fresh.sourceKind,
      lastSeenAt: new Date().toISOString(),
      metadataSource: { ...(fresh.metadataSource || {}), ...(saved.metadataSource || {}) },
    };
    // A title that only ever came from the file name gives way to a better reading of it.
    for (const field of ['title', 'authors']) {
      if (!/^(device filename|missing)$/.test(saved.metadataSource?.[field] || '') || !fresh[field]?.length) continue;
      merged[field] = fresh[field];
      merged.metadataSource[field] = fresh.metadataSource?.[field] || saved.metadataSource[field];
    }
    return merged;
  }

  function saveScan(result) {
    const state = read();
    const id = libraryId(result.device);
    const previous = own(state.libraries, id) || {};
    const previousByKey = new Map();
    for (const saved of previous.items || []) {
      previousByKey.set(`id:${saved.id}`, saved);
      for (const key of identityKeys(saved)) if (!previousByKey.has(key)) previousByKey.set(key, saved);
    }
    const items = (result.items || []).map(item => {
      let saved = previousByKey.get(`id:${item.id}`);
      if (!saved) {
        for (const key of identityKeys(item)) {
          saved = previousByKey.get(key);
          if (saved) break;
        }
      }
      return mergeScannedItem(item, saved);
    });
    const now = new Date().toISOString();
    state.libraries[id] = {
      id,
      name: previous.name || result.device.name || 'Kindle Library',
      kind: 'kindle-mtp',
      device: { ...result.device, connected: true },
      createdAt: previous.createdAt || now,
      lastScannedAt: now,
      lastOpenedAt: now,
      items,
      calibre: result.calibre || previous.calibre || null,
      sync: previous.sync || null,
    };
    state.activeLibraryId = id;
    write(state);
    return state.libraries[id];
  }

  const EDITABLE = ['type','title','subtitle','authors','isbn','asin','publisher','language','description','coverUrl','series','seriesIndex','tags','collections','storygraph','storygraphId','storygraphUrl'];

  function provenanceLabel(provenance, key) {
    const entry = own(provenance, key);
    const source = entry && typeof entry === 'object' ? entry.source : entry;
    if (!source || typeof source !== 'string' || source === 'manual') return '';
    return source;
  }

  function updateItem(libraryIdValue, itemId, patch = {}) {
    const state = read();
    const library = own(state.libraries, libraryIdValue);
    if (!library) return null;
    const index = (library.items || []).findIndex(item => item.id === itemId);
    if (index < 0) return null;
    const current = library.items[index];
    const suppliedSource = patch.metadataSource && typeof patch.metadataSource === 'object' ? patch.metadataSource : {};
    const editedSource = { ...(current.metadataSource || {}), ...suppliedSource };
    for (const key of EDITABLE) {
      if (!(key in patch) || JSON.stringify(patch[key]) === JSON.stringify(current[key])) continue;
      // A caller that says where a value came from (enrichment, Goodreads,
      // the metadata inspector's provenance) wins over the generic label.
      if (Object.hasOwn(suppliedSource, key)) continue;
      editedSource[key] = provenanceLabel(patch.metadataProvenance, key) || 'Kindred edit';
    }
    library.items[index] = { ...current, ...patch, metadataSource: editedSource, id: itemId, updatedAt: new Date().toISOString() };
    write(state);
    return library.items[index];
  }

  function replaceItem(libraryIdValue, item) {
    return updateItem(libraryIdValue, item.id, item);
  }

  function updateLibrary(id, patch = {}) {
    const state = read();
    if (!own(state.libraries, id)) return null;
    state.libraries[id] = { ...state.libraries[id], ...patch, id, updatedAt: new Date().toISOString() };
    write(state);
    return state.libraries[id];
  }

  function rename(id, name) {
    const state = read();
    if (!own(state.libraries, id)) return null;
    state.libraries[id].name = String(name || '').trim() || state.libraries[id].name;
    write(state);
    return state.libraries[id];
  }

  return { read, write, list, get, active, setActive, saveScan, updateItem, replaceItem, updateLibrary, rename, libraryId, stateFile };
}
