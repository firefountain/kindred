import os from 'node:os';
import path from 'node:path';
import { createLibraryStore } from '../src/libraryStore.js';
import { createLocalStore } from '../src/localStore.js';
import {
  readConfig, createTelegramClient, scanChannels, downloadPdf,
} from '@kindred/source-telegram';

const dataDir = process.env.KINDRED_DATA_DIR
  || (process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'Kindred')
    : path.join(os.homedir(), '.local', 'share', 'kindred'));

const config = readConfig(dataDir);
if (!config.apiId || !config.apiHash) {
  console.error('Run `pnpm --filter kindred-server telegram:login` first.');
  process.exit(1);
}
if (!config.channels?.length) {
  console.error('No channels configured. Re-run telegram:login and add channels.');
  process.exit(1);
}

const doImport = process.argv.includes('--import');
const sinceDays = Number(process.env.TELEGRAM_SINCE_DAYS) || 2;

const client = createTelegramClient({ dataDir, apiId: config.apiId, apiHash: config.apiHash });
await client.connect();

const { found, errors } = await scanChannels(client, config, {
  sinceDays,
  onProgress: event => {
    if (event.phase === 'channel') console.log(`scanning @${event.channel}`);
  },
});

if (!found.length) console.log('No matching PDFs found.');
for (const item of found) {
  console.log(`${item.date.slice(0, 10)}  @${item.channel}  ${Math.round(item.size / 1024)} KB  ${item.name}`);
}

if (doImport && found.length) {
  const store = createLibraryStore(dataDir);
  const local = createLocalStore(store, { dataDir });
  local.ensureShelf();
  for (const item of found) {
    try {
      const pdf = await downloadPdf(client, item);
      const result = await local.addBook({
        buffer: pdf.buffer,
        md5: pdf.md5,
        fileName: pdf.fileName,
        type: 'periodical',
        format: 'PDF',
        tags: ['news', `telegram:${item.channel}`],
      });
      console.log(result.duplicate ? `duplicate ${pdf.fileName}` : `imported ${pdf.fileName}`);
    } catch (error) {
      console.error(`failed ${item.name}: ${error.message}`);
    }
  }
}

for (const error of errors) console.error(`@${error.channel}: ${error.error}`);
await client.disconnect();
