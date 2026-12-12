import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { readConfig, writeConfig, writeSession, normalizeChannel } from '@kindred/source-telegram';

const dataDir = process.env.KINDRED_DATA_DIR
  || (process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'Kindred')
    : path.join(os.homedir(), '.local', 'share', 'kindred'));

const rl = readline.createInterface({ input: stdin, output: stdout });
const ask = question => rl.question(question);

const config = readConfig(dataDir);
let apiId = config.apiId || process.env.TELEGRAM_API_ID;
let apiHash = config.apiHash || process.env.TELEGRAM_API_HASH;

if (!apiId || !apiHash) {
  console.log('Create an app once at https://my.telegram.org/apps to get api_id and api_hash.');
  if (!apiId) apiId = (await ask('api_id: ')).trim();
  if (!apiHash) apiHash = (await ask('api_hash: ')).trim();
}

const client = new TelegramClient(new StringSession(''), Number(apiId), apiHash, { connectionRetries: 5 });
await client.start({
  phoneNumber: () => ask('Phone (international, e.g. +351...): '),
  phoneCode: () => ask('Login code from Telegram: '),
  password: () => ask('Two-step password (blank if none): '),
  onError: error => console.error(error.message),
});

writeSession(dataDir, client.session.save());

const existing = (config.channels || []).join(', ');
const answer = (await ask(`Channels to watch (comma separated)${existing ? ` [${existing}]` : ''}: `)).trim();
if (answer) {
  const channels = [...new Set(answer.split(',').map(normalizeChannel).filter(Boolean))];
  writeConfig(dataDir, { ...config, apiId: Number(apiId), apiHash, channels, terms: config.terms });
}

console.log(`Session saved. Config: ${path.join(dataDir, 'telegram.json')}`);
await client.disconnect();
rl.close();
