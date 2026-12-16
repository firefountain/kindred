# Kindred

An API-first, EPUB-first ebook library manager with direct Kindle MTP support.

Kindred is not a Calibre frontend. It owns its library model, metadata engine, device adapters, provider pipeline, and HTTP API.

## Principles

- EPUB is the canonical editable book format.
- Kindred is the source of truth; devices synchronize with Kindred.
- Device formats are edge concerns.
- The Vue application is one API client, not the application core.
- Local libraries survive source upgrades under the OS application-data directory.
- No Calibre dependency.

## Current status

Kindred currently includes:

- persistent remembered libraries and Kindle MTP scanning
- direct book upload to Kindle
- `@kindred/epub-core` for embedded EPUB metadata and cover read/write
- `@kindred/metadata-core` for canonical metadata and deterministic merging
- `@kindred/plugin-core` for metadata provider registration and execution
- `@kindred/metadata-engine` for field-level scoring, provenance, conflicts, and cover ranking
- Open Library and Google Books provider plugins
- `@kindred/metadata-service` for concurrent provider orchestration and resolution
- a reusable Vue UI package and app-shell preview

The current integration milestone is Metadata API v2, followed by the live metadata inspector, local persistence, EPUB writeback verification, and the reviewed import-to-Kindle flow.

See [the next two-day execution plan](docs/plans/KINDRED_NEXT_2_DAYS_PLAN.md).

## Shelf, Store, Kindle

The main places:

- **Shelf** — your local books (EPUB), kept under the OS application-data directory. Books come *in* here: add EPUB files, CBZ or CBR comics, or ZIPs of them, or get them from the Store. Each book is enriched with metadata on arrival. Editing a shelf book changes only your local copy.
- **Store** — discovery only. What you take from it lands on the Shelf.
- **Kindle** — what is on the device, as of the last scan. Books go *out* here: pick covers on the Shelf and press **Send**, or open one book and use **Send to Kindle** (the shelf keeps its copy, and the Kindle list refreshes). The Kindle page lists second copies, leftovers and unidentified files first, and **Delete** removes a book from the device together with its `.sdr` folder of notes and highlights. Tick several to delete them at once. To delete from the shelf, pick covers, or open a book, and use **Delete from shelf**. Editing a Kindle book and **Update Kindle catalogue** write to `metadata.calibre` on the device.

### Sending books

Kindles do not open EPUB files copied over USB, so Kindred converts each EPUB on its way out and stamps the shelf's title, authors, description and cover on it. The shelf keeps the EPUB. PDFs are sent as they are.

Comics (CBZ and CBR) are sent as Kindle files with a cover, in grey, for reading with the Kindle held sideways. Each page is cut between its panels into two or three pieces, sized for the Kindle Scribe's 2480 × 1860 screen, so small lettering can be read without zooming. A double page is shown whole first. Dark pages are lightened, because e-ink has no glow of its own (`MIDDLE` in `server/src/comicFile.js` sets how much). Kindles limit each picture to 128 KB, which would blur a whole page, so a page is made of overlapping strips. Title, writer and the manga reading direction come from the file's `ComicInfo.xml` when it has one. Gaps are filled from Apple Books and Open Library, by the series and number in the file name, and only when their records agree; the Store fills in missing authors and covers the same way. This uses `bsdtar` and `sips`, which come with macOS.

The conversion uses [kindling](https://github.com/open-greek/kindling) (MIT), which is not bundled. Download `kindling-cli` for your system, make it executable, and save it as `tools/kindling-cli` in the Kindred data folder (on a Mac, `~/Library/Application Support/Kindred`). It is also found on your `PATH`, or wherever `KINDRED_KINDLING` points.

### Reading

Every scan also reads the small files the Kindle keeps beside each book (`.sdr` folders): share read, time spent, words, last visit and the dates of highlights. Nothing is written to the Kindle. Percentages show on the Shelf, the Kindle list and each book's page, where you can also set them by hand; the most recent of the two counts. **Reading** adds them up: books in progress with time left at your own pace, days you read, time by week, and finished books (95% or more). The Kindle keeps only a running total per book, so weekly time is the difference between scans and starts with the second one. The history is in `reading.json` in the data folder and stays when a book leaves the Kindle.

### Book details

Publisher, language and ISBN always come from one edition, and audiobook editions are ignored. **Recheck details** (Shelf and Kindle) walks through your books and shows your details beside what the sources say; only what you pick is saved, and the Kindle itself is not touched.

Details come from Open Library, Apple Books (descriptions, genres, covers) and Wikidata (series). **Settings** (the gear) switches sources on and off, checks that they answer, and holds the Google Books, ISBNdb and Anna's Archive keys. It also sets the folder your books are kept in; changing it moves the shelf's books there, named by title and author. Keys are stored in Kindred's data folder, readable only by your user account, and are never sent back to the browser; `GOOGLE_BOOKS_API_KEY` and `ISBNDB_API_KEY` still work and take precedence.

Each book's page suggests what to read next: the rest of its series, more by the author, and similar books. What a book is about (zombies, plague, heists) is read from its description as well as its tags, and a suggestion must share at least one such theme, not only a genre; the list of themes is in `packages/provider-open-library/src/themes.js`. These come from Open Library, leave out books you already have, and link to a Store search. **For you** combines them across your whole library. Its first run takes about five seconds a book; answers are then kept for a month in `recommendations.json` in the data folder. **Hide** drops a suggestion for good; Settings lists hidden books and can bring them back.

Store searches (a week), each source's book details (a month) and web covers are kept in `cache/` in the data folder, up to about 400 MB with the oldest dropped first. A saved search says how old it is and offers **Search again**; if the site is down, the last saved answer is shown. Settings can clear all of it.

### Design language

The app is ink on grey and the books bring the colour. Colours, type and shapes are the `--k-*` tokens in `packages/ui/src/styles.css`, which also states the rules for using them; light and dark follow the system setting. Run `pnpm --filter kindred-web design` to see the components. The original design canvas (screens, foundations and components) is kept as source in `docs/design`; it is a snapshot from the Claude Design canvas and needs that canvas to render.

## Repository

```text
web/                              Vue client
server/                           Kindred HTTP API and Kindle MTP adapter
packages/epub-core/               EPUB metadata and cover engine
packages/metadata-core/           Canonical metadata model
packages/metadata-engine/         Field resolution, provenance and conflicts
packages/metadata-service/        Provider orchestration
packages/plugin-core/             Metadata plugin registry
packages/provider-open-library/   Open Library provider
packages/provider-google-books/   Google Books provider
packages/ui/                      Shared Vue design system
docs/architecture/                Architecture decision records
docs/plans/                       Execution plans
```

## Start

```bash
pnpm install
pnpm dev
```

Open `http://localhost:4310`. The API listens on `http://localhost:4311`.

### Server configuration

The API has no user accounts, so it is locked down by default:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4311` | API port. |
| `KINDRED_HOST` | `127.0.0.1` | Interface to bind. Set `0.0.0.0` only on a trusted network, together with `KINDRED_API_TOKEN`. While bound to loopback, requests whose `Host` is not a loopback name (or an allowed origin's host) are refused, which blocks DNS-rebinding pages. |
| `KINDRED_ALLOWED_ORIGINS` | `http://localhost:4310,http://127.0.0.1:4310` | Comma-separated browser origins allowed by CORS. Any non-GET/HEAD/OPTIONS request carrying an `Origin` outside this list gets `403` (form/multipart posts skip CORS preflight). Requests without an `Origin` (curl, scripts) are unaffected; the Vite dev proxy forwards the web app's own origin, which is allowed. |
| `KINDRED_API_TOKEN` | unset | When set, every `/api` request must send `Authorization: Bearer <token>` (otherwise `401`). The web app does not send it by itself. |
| `KINDRED_DATA_DIR` | OS app-data folder | Where `kindred-state.json` and backups live. An unreadable state file is moved to `kindred-state.json.corrupt-<timestamp>` (with a loud log line) instead of being overwritten. |

## Test

```bash
pnpm test
pnpm build
```

## EPUB core

`@kindred/epub-core` can read and rewrite title, authors, language, publisher, description, subjects/tags, ISBN, series, series index, and an existing cover image directly inside an EPUB file.

The next device-write milestone is:

```text
download EPUB over MTP
→ rewrite through epub-core
→ upload it back
→ download and verify the embedded metadata
```

## Store (LibGen / Anna's Archive)

The Store tab browses Anna's Archive and downloads EPUBs and CBR/CBZ comics into a local shelf
under the OS application-data directory. Books are enriched with the free
metadata providers as soon as they are downloaded, and can be sent to a Kindle
later from the shelf.

Anna's Archive membership is optional but recommended: the secret key unlocks
fast downloads and skips the browser check. Set it in the Store tab, or via
`KINDRED_ANNAS_KEY`.

Notes:

- Search uses the authenticated HTML search, with LibGen as an automatic
  fallback if the browser check fails.
- Downloads prefer the member JSON API, then the slow-download page, then
  LibGen mirrors. Every file is verified by MD5 before it is accepted.
- Anna's Archive is a shadow library; use is personal. Local shelf files live in
  `<data dir>/local-books`, covers in `<data dir>/covers`.
- Kindle sync is explicit: open a shelf item and use "Send to Kindle".

Probe the provider without the UI:

```bash
KINDRED_ANNAS_KEY=... pnpm --filter kindred-server annas:probe "dune"
```

## Publications

The Store also builds reflowable EPUB "editions" from newspaper feeds (Público,
Observador, ECO, RTP). Articles are extracted, images embedded, and the digest is
saved to Library › Periodicals — no PDF or conversion step needed. Anna's
Archive `content=magazine` is still the route for back issues and magazines.

### Printed editions

The Store also pulls the actual print replica of Público (Lisboa, Porto, Fugas,
Ípsilon, Inimigo Público) as page images and assembles a fixed-layout PDF that
lands in Library › Periodicals. Pages come from the same CDN the Público
e-reader uses; no login or browser is needed.

## Telegram channels

Newspaper PDFs are mostly shared in Telegram channels. Kindred can scan channels
you follow and import matching PDFs to the shelf.

1. Get `api_id`/`api_hash` from https://my.telegram.org/apps (once).
2. `pnpm --filter kindred-server telegram:login` — phone + code + 2FA; enter the
   channel handles (or save them later in the Store tab).
3. Store → **Telegram channels** → Scan, then Import. CLI: `telegram:pull`
   (`--import` to store directly).

Suggested channels: `jornais_e_revistas`, `jornaisdiarios_revistas_pt`,
`jornaiserespistasportugal`, `jornaiserevistaspt`, `jornaisdeportugal`,
`jornaisportugal`, `jornais_periodicos`.

The session file lives in `<data dir>/telegram.session` (0600). Telegram is a
user-session client, so it can read any channel the logged-in account follows.

Anna's Archive went offline in December 2026. Kindred now treats LibGen
(`libgen.li/.la/.vg`) as the primary source and keeps Anna's as an optional
first try when it returns. Downloads are MD5-verified per mirror.

## Usenet (Deepbrid)

Store → **Usenet (Deepbrid)** searches NZBIndex for complete EPUB/PDF posts,
fetches the NZB, and asks Deepbrid to assemble it. Only EPUB/PDF files are
downloaded; passworded posts are rejected. Paste your Deepbrid API key once
(stored `0600`), or set `DEEPBIRD_API_KEY`. For periodicals, the printed-edition
and Telegram paths remain the better fit.

## StoryGraph

StoryGraph metadata (description, genres, moods, cover, rating) joins book
searches. Cloudflare blocks bots, so paste your signed-in browser cookies in
Settings → StoryGraph (`cf_clearance` and `_storygraph_session`). Kindred uses
them server-side only and never needs your password.
