# Backlog

Features and improvements deferred for future releases.

---

## Waiting on upstream: dependency fixes (tar 8 in electron-builder and Capacitor, and others)

`npm audit` reports `tar` 7.5.24 (high, about 20 advisories, all fixed only in tar 8). It comes
from build tools, not from anything shipped: electron-builder's `app-builder-lib` and
`node-gyp` (via `@electron/rebuild`) package Desktop, and `@capacitor/cli` builds the phone app.
Core uses tar 8 already.

No stable release of either tool takes tar 8 yet (checked 2026-12-11), and forcing it with an
npm `overrides` entry didn't apply cleanly (it dropped most of electron-builder's packages from
the lockfile). So we wait for:

- **electron-builder 27** (stable). `app-builder-lib@27.0.0-alpha.18` requires `tar ^8.0.2`
  (electron-builder PRs #10687, #10703). A major: read the v27 migration notes, then build the
  installers on each platform.
- **@capacitor/cli 9.1.2 or later** (stable). Capacitor issue #8780 was closed as fixed on
  2026-12-07; the fix is in the 9.x nightlies. `apps/mobile` is on Capacitor 8.6.0, so this is a
  major upgrade too (`npx cap sync`, then an iOS and Android build).

When both are out: upgrade them, check `npm ls tar` shows only tar 8, and confirm `tar` is gone
from `npm audit`. node-gyp 13 (tar 8) needs Node 24.15 or later; `.nvmrc` says `24`.

### Other `npm audit` entries waiting on upstream (checked 2026-12-11)

Our direct dependencies are already at their latest versions here; the fix has to come from a
new release. npm `overrides` don't help in this repo: npm only applies them when the whole
lockfile is regenerated (about 270 unrelated package changes).

| Advisory | Comes from | Waiting for |
|---|---|---|
| `css-what` < 8.1 (production: Core's html actions) | `cheerio` 1.2.0 → `cheerio-select` 2.1.0 (`css-what ^6`) | a `cheerio-select` / `cheerio` release on `css-select` 7 |
| `minimatch` 10 (production) | `archiver` 8.0.0 → `readdir-glob ^3` | an `archiver` release on `readdir-glob` 4 |
| `glob` 7 (production) | `puppeteer-extra-plugin-stealth` 2.11.2 → `rimraf` 3 | nothing (no release since 2023). Not reachable: `rimraf` only deletes the temporary browser profile, whose name has no wildcards, and passes no `ignore` patterns. Reconsider only if a Puppeteer upgrade breaks the plugin or sites start blocking it |
| `glob` 13, `minimatch` 10 (dev) | `@vue/test-utils` 2.6.0 → `js-beautify` 2.0.3 | a `js-beautify` release on `editorconfig` 4 / `glob` 14 |
| `glob`, `minimatch` (dev) | electron-builder 26 (`@electron/asar`, `@electron/universal`, `temp`) | electron-builder 27, with tar above |
| `vite` 5, `esbuild` 0.21 (dev, docs site) | `vitepress` 1.6.4 | `vitepress` 2 stable (now `2.0.0-alpha.21`) |
| `glob` 7 via `copyfiles` (production) | `node-ipc` 12 | our move to `node-ipc` 14, which changes the socket location (see below) |

### node-ipc 14

14.0.0 drops `copyfiles`, and the code looked clean (same maintainer, MIT, no network or
process calls). It changes where local sockets live: a per-user directory
(`$TMPDIR/node-ipc-<uid>/` or `$XDG_RUNTIME_DIR/node-ipc/`) instead of `/tmp/`, checked for
owner and mode when the server starts. Core, the CLI, Desktop and Server must move together,
`apps/cli/src/Core.ts` and Desktop's `CoreLauncher.ts` (which look for `/tmp/app.tipeline_core`
to see whether Core runs) must follow, and an older CLI or Desktop won't find a newer Core.
Other changes: `null` and empty-string payloads are no longer turned into `{}`, and servers no
longer read `data.id` unless `identifyPeer` is set.

---

## Plugin isolation on Windows and Linux

Only macOS isolates plugin hosts with the system's sandbox (organization-trust.md, decision 4).
Linux: `bubblewrap`. Windows: AppContainer, plus reading the policy file's ACLs. Needed before
the first Windows or Linux build; see RELEASING.md, "Before the first Windows or Linux build".

---

## Action error handling

### Retry on error
Allow an action to automatically retry a configurable number of times before
giving up. Useful for transient failures like network timeouts or flaky APIs.

Proposed config:
```yaml
- group: api
  name: request
  onError: retry
  retryCount: 3
  retryDelay: 2000   # ms between attempts
  params:
    url: https://example.com/endpoint
```

### Error sub-block (on-error branch)
Allow an action to define a list of sub-actions that execute only when that
action fails, before deciding whether to halt or continue the pipeline.
Similar to a try/catch block at the action level.

Proposed config:
```yaml
- group: file
  name: read
  params:
    path: /tmp/data.txt
  onErrorActions:
    - group: notification
      name: send
      params:
        message: "File read failed, using default"
    - group: variable
      name: set
      params:
        name: fileContent
        value: ""
```

---

## PDF actions

New actions to round out `apps/core/src/action/actions/pdf`, currently
limited to extractText, extractImage, merge, getPageCount, and splitPages.

- rotate — fix scanned-page orientation
- extractPages — pull an arbitrary page range (not just single-page split)
- watermark / addText — stamp pages (common for invoices/approvals)
- encrypt / decrypt — password-protect or unlock PDFs
- toImages — render whole pages as images (thumbnails/previews), distinct
  from extractImage which only pulls embedded raster images
- fromImages — build a PDF from a set of images (scan-to-PDF workflows)

Likely needs `pdf-lib` as a dependency for page manipulation (rotate,
extractPages, watermark, encrypt/decrypt) since `unpdf` and
`pdf-merger-js` don't support it.

---

## App components

### Camera / barcode scanner (roadmap #35)
An app component that uses the computer's camera to take a photo or scan a
barcode / QR code, and hands the result to the app (`<id>.value`, a `scan` or
`capture` event) — e.g. scan a product code, then run a lookup workflow.

Things to settle first:
- **Permissions.** Since #34, embedded frames are denied camera access; the app's
  own window still may ask. On macOS the packaged app also needs
  `NSCameraUsageDescription` and `systemPreferences.askForMediaAccess('camera')`,
  and the user can refuse — the component must say so and offer a retry.
- **Decoding.** Chromium's `BarcodeDetector` exists on macOS but not on Windows /
  Linux, so a library (e.g. ZXing) is needed for the same behaviour everywhere.
- **Photos.** Where a captured photo goes: a data URL in state (small), or a file
  under `~/Tipeline` handed to the workflow as a path (like the file dropzone).
- **Remote workspaces.** The camera is on this computer; a photo must be sent to
  the server rather than referenced by a local path.
- **Fallback.** A text box to type the code when there is no camera.

### Signature pad (roadmap #39)
An input to draw a signature (mouse, trackpad or pen) and hand it to a workflow —
e.g. a delivery confirmation or an approval with a signature on the PDF.

Things to settle first:
- **Value.** A PNG data URL in `<id>.value` (small enough for a signature), or a
  file under `~/Tipeline` like the file dropzone; and an "empty" check for `required`.
- **Same as other inputs.** Standalone Input type and form field type (`signature`),
  with Clear, and the stepper / form checks treating an empty pad as missing.
- **Ink.** Pen pressure and smoothing (pointer events), stroke color/width, and how it
  looks in dark mode (the saved image should stay dark ink on transparent/white).
- **Records.** Whether to keep who signed and when next to the image.

### Rating (roadmap #40)
Stars (or another icon) to pick a score — feedback forms, reviews, priorities.

Things to settle first:
- **Where.** An Input / form field type (`rating`) like the slider (#33), so forms get
  it too; `max` (default 5), half steps, and an icon choice (star, heart, circle).
- **Read-only display.** Showing a score in a table column or Details field
  (`format: rating`) may be the more common need than picking one.
- **Keyboard.** Arrow keys and clearing back to "no rating" (0 vs empty for `required`).

### Microphone / voice recorder (roadmap #44)
An input that records audio from the microphone and hands it to a workflow — a voice
note, a dictated message for an AI action to transcribe, a spoken inspection report.

Things to settle first:
- **Permissions.** Since #34 only Tipeline's own window may ask for the microphone
  (embedded pages can't); on macOS the packaged app needs `NSMicrophoneUsageDescription`
  and `systemPreferences.askForMediaAccess('microphone')`, and a refusal must be explained
  with a way to retry.
- **Value.** The recording as a file under `~/Tipeline` (like the file dropzone; the
  workflow gets a path) rather than a data URL in state — recordings get large. Format:
  `webm/opus` from MediaRecorder, or convert to `wav`/`mp3` for workflows (ffmpeg is
  already used by the audio actions).
- **Same as other inputs.** Input / form field type `audio` with record, stop, play back
  (the Video / audio player from #38), re-record and clear; `required`; a max length.
- **Remote workspaces.** The recording is made here; it has to be uploaded to the server
  rather than referenced by a local path.

### QR code display (roadmap #49)
A component that draws a QR code (or a barcode) from a value — a ticket, a payment link,
a Wi-Fi login, a record's id for a label — without a workflow having to make an image.
Today the QR Code Maker example does it with a workflow and an Image component.

Things to settle first:
- **Library.** Core already has `qrcode`; the desktop would need it too (or a lighter
  encoder) — SVG output, so it stays sharp at any size and in dark mode (quiet zone and
  dark modules on white, since scanners need the contrast).
- **Props.** `value` (bindable), error correction level, size / fit, colors, an optional
  logo in the middle, and a caption.
- **Barcodes.** Whether Code 128 / EAN belong in the same component (`kind`), which needs
  another library.
- **Getting it out.** Copy as image / save as PNG or SVG, and printing labels — or a
  workflow output with the same drawing for PDFs.
