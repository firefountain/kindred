import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { TelegramClient, Api } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';

export const DEFAULT_TERMS = Object.freeze([
  'publico', 'público', 'expresso', 'fugas', 'ipsilon', 'ípsilon', 'inimigo publico', 'jornal', 'diario', 'diário',
]);

function configPath(dataDir) { return path.join(dataDir, 'telegram.json'); }
function sessionPath(dataDir) { return path.join(dataDir, 'telegram.session'); }

export function readConfig(dataDir) {
  try { return JSON.parse(fs.readFileSync(configPath(dataDir), 'utf8')); }
  catch { return { channels: [], terms: [...DEFAULT_TERMS] }; }
}

export function writeConfig(dataDir, config) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = configPath(dataDir);
  fs.writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
}

export function readSession(dataDir) {
  try { return fs.readFileSync(sessionPath(dataDir), 'utf8').trim(); }
  catch { return ''; }
}

export function writeSession(dataDir, session) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = sessionPath(dataDir);
  fs.writeFileSync(file, session, { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
}

export function filenameOf(message) {
  const attributes = message?.document?.attributes || message?.media?.document?.attributes || [];
  for (const attribute of attributes) {
    if (attribute instanceof Api.DocumentAttributeFilename) return attribute.fileName;
  }
  return '';
}

export function isPdf(message) {
  const document = message?.document || message?.media?.document;
  if (!document) return false;
  return document.mimeType === 'application/pdf' || /\.pdf$/i.test(filenameOf(message));
}

export function matchesTerms(name, terms = DEFAULT_TERMS) {
  const value = String(name || '').toLowerCase();
  return terms.some(term => value.includes(String(term).toLowerCase()));
}

export function createTelegramClient({ dataDir, apiId, apiHash, clientFactory }) {
  if (!apiId || !apiHash) throw new Error('Telegram apiId and apiHash are required');
  const factory = clientFactory || ((session, id, hash) => new TelegramClient(new StringSession(session), id, hash, { connectionRetries: 5 }));
  return factory(readSession(dataDir), Number(apiId), apiHash);
}

export function normalizeChannel(value = '') {
  return String(value)
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^t\.me\//i, '')
    .replace(/^@/, '')
    .replace(/\/.*$/, '');
}

/**
 * Walk the configured channels and collect recent PDF documents matching the
 * configured terms. `sinceDays` bounds the walk; `perChannel` bounds requests.
 */
export async function scanChannels(client, config, options = {}) {
  const since = Date.now() / 1000 - (options.sinceDays || 4) * 86400;
  const toggle = options.onProgress || (() => {});
  const found = [];
  const errors = [];

  for (const raw of config.channels || []) {
    const channel = normalizeChannel(raw);
    if (!channel) continue;
    toggle({ phase: 'channel', channel });
    let offset = 0;
    try {
      for (let page = 0; page < (options.pages || 3); page += 1) {
        const messages = await client.getMessages(channel, {
          limit: 100,
          offsetId: offset || 0,
          filter: new Api.InputMessagesFilterDocument(),
        });
        if (!messages.length) break;
        let reachedOld = false;
        for (const message of messages) {
          offset = message.id;
          const date = message.date?.getTime?.() / 1000 || 0;
          if (date < since) { reachedOld = true; continue; }
          if (!isPdf(message)) continue;
          const name = filenameOf(message) || `document-${message.id}.pdf`;
          if (!matchesTerms(name, config.terms)) continue;
          found.push({ channel, messageId: message.id, name, size: message.document?.size || 0, date: message.date?.toISOString?.() || '', message });
        }
        if (reachedOld) break;
      }
    } catch (error) {
      errors.push({ channel, error: error.message });
    }
  }
  return { found, errors };
}

export async function downloadPdf(client, item) {
  const buffer = await client.downloadMedia(item.message, {});
  if (!buffer?.length) throw new Error(`Empty download for ${item.name}`);
  return {
    buffer,
    fileName: item.name,
    md5: crypto.createHash('md5').update(buffer).digest('hex'),
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
  };
}
