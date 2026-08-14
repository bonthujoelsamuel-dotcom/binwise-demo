# BinWise — Know Your Bin ♻️

A mobile-first Progressive Web App for municipal waste sorting. Point your camera
at any item, and BinWise tells you which bin it belongs in — Blue (Recycling),
Green (Compost), or Black (Garbage) — using Toronto's Waste Wizard as the V1
rule source.

Built as a **zero-build, instantly deployable PWA**: plain HTML/CSS/JS + Tailwind
(vendored Play CDN build) + ZXing (vendored) + a service worker. No Node, no npm,
no build step.

---

## Features

- **Live camera feed** (rear camera via `getUserMedia`, `object-fit: cover`),
  requested on load with graceful, stylized error states for permission denials,
  missing cameras, busy cameras, and insecure contexts.
- **Two recognition modes** toggled at the bottom of the screen:
  - **Scan Barcode** — continuous ZXing scanning of the viewfinder. On a hit,
    performs a (simulated) Open Food Facts lookup, then maps the product to a
    sorting rule.
  - **Identify Object** — a shutter button captures a frame, runs a (simulated)
    Google Cloud Vision label detection, then maps the label to a sorting rule.
- **Result bottom sheet** — slides up with a massive color-coded header
  (Blue/Green/Black), the item name, a data-provenance label, and a swipe-down
  (or button/Escape/backdrop) to close and instantly return to the camera.
- **Sensory feedback** (`js/feedback.js`) — the moment a barcode is read or a
  photo is captured you get a haptic pulse (`navigator.vibrate`), a synthesized
  shutter click (Web Audio — zero audio assets, fully offline), and a brief
  green flash on the viewfinder. Every channel degrades gracefully.
- **Municipal rules engine** (`js/rules.js`) — 26 Toronto Waste Wizard-style
  rules with keyword matching, category fallbacks, and an "unsure" state.
- **PWA**: installable (`manifest.webmanifest`), offline-capable via
  `sw.js` (precaches the app shell; Tailwind + ZXing are vendored locally so no
  CDN is needed at runtime).

---

## Project structure

```
binwise/
├── index.html              # App shell: camera feed, viewfinder, controls, modal
├── manifest.webmanifest    # PWA manifest (icons included)
├── sw.js                   # Service worker (precache + offline fallback)
├── icons/                  # Generated PNG icons (see tools/genicon.c)
├── vendor/
│   ├── tailwind.js         # Tailwind "Play CDN" build (vendored for offline)
│   └── zxing.min.js        # @zxing/library UMD build (vendored for offline)
├── js/
│   ├── main.js             # Bootstrap + state machine (mode switching, flows)
│   ├── camera.js           # getUserMedia lifecycle + error classification + frame capture
│   ├── barcode.js          # Continuous ZXing scanning wrapper
│   ├── services.js         # Live Open Food Facts + Gemini vision prompt, offline mocks
│   ├── rules.js            # Sorting rules engine (Toronto dataset, Supabase-ready)
│   ├── ui.js               # Permission screen, loading, toasts, bottom sheet
│   └── feedback.js         # Haptics + shutter sound + green success flash
└── tools/
    ├── serve.c             # Zero-dependency static server (no Node/Python needed)
    └── genicon.c           # Icon generator (C + zlib)
```

Each JS module attaches a documented API onto the shared `window.BinWise`
namespace and has no knowledge of the others except through that API — swap any
file without touching the rest.

---

## Run it locally

**Option A — the bundled server (no Node/Python required):**

```bash
cd binwise
gcc tools/serve.c -O2 -o tools/serve        # macOS / Linux / MSYS2
gcc tools/serve.c -O2 -o tools/serve.exe -lws2_32   # Windows / MSYS2
./tools/serve 8000 .
# open http://localhost:8000
```

To test on your phone: run on your computer, find its LAN IP (`ipconfig` /
`ifconfig`), and open `http://<LAN-IP>:8000` on the phone (same Wi-Fi).
Note: real camera access requires a **secure context** — `localhost` counts;
a raw LAN IP may not on some browsers, in which case deploy to HTTPS instead.

**Option B — any static file server** (Node, Python, etc.):

```bash
npx serve binwise          # or: python3 -m http.server -d binwise 8000
```

> During local development the service worker is intentionally not registered
> (only HTTPS deployments get it), so every reload picks up fresh files.

---

## Deploy to a live URL (immediately)

This is a static site — deploy the `binwise/` folder anywhere that serves
static files over HTTPS:

1. **Netlify Drop** — drag-and-drop the `binwise/` folder onto
   https://app.netlify.com/drop → live HTTPS URL in seconds.
2. **Vercel** — `npx vercel binwise`.
3. **GitHub Pages** — push `binwise/` as a static site.

Camera + service worker + install prompt all require HTTPS; Netlify/Vercel/GH
Pages give you that for free.

---

## Swapping the mocks for real data

Every simulated call lives in **`js/services.js`**, shaped exactly like the real
fetch it will replace, and every response carries `isMock: true` so the UI can
label provenance honestly.

### 1. Barcode → product (real Open Food Facts, live by default)

`lookupProductByBarcode()` now queries the real Open Food Facts API
(CORS-enabled, free, no key) and falls back to the mock catalog on any
failure — offline, timeout, or a barcode not indexed in the database — so
scanning always produces a result. The modal's provenance line says
"Open Food Facts" for live hits and "Open Food Facts (simulated)" for fallbacks.

It hits the v0 product endpoint the OFF docs describe —
`{baseUrl}/api/v0/product/<barcode>.json` — and maps the response in
`mapOpenFoodFacts()`: the product name and `packaging_tags` (e.g.
`en:plastic-bottle`) become `searchText`, the exact string sent to your
Supabase `waste_rules` table (see below).

Tune it via `window.BinWise.config.openFoodFacts` (e.g. in `js/main.js`):

```js
window.BinWise.config.openFoodFacts = {
  baseUrl: 'https://ca.openfoodfacts.org', // regional mirror (optional)
  enabled: true,                           // false → always use the mock
};
```

Live responses are mapped in `mapOpenFoodFacts()`: the product name, brand,
categories, packaging text, and `packaging_tags` (e.g. `en:plastic-bottle`)
are folded into the `query` the rules engine searches — that's how a real
barcode still lands in the correct bin.

### 2. Object → label (real Gemini vision prompt, key-gated)

`identifyObject()` sends the captured frame to Google's **Gemini**
`generateContent` API together with a strict instruction prompt — the legacy
Vision `LABEL_DETECTION` endpoint has no prompt support, so Gemini is the
faithful way to do prompt engineering. The exact prompt (`VISION_PROMPT` in
`js/services.js`) tells the model to:

> Analyze this image and identify ONLY the generic physical packaging
> material. Ignore all brand names, logos, text, or liquids inside. Classify
> the item into one of the following exact categories: [Plastic Bottle,
> Aluminum Can, Cardboard Box, Glass Jar, Paper Cup, Styrofoam, Soft Plastic
> Wrapper]. Return only the category name, nothing else.

The response is cleaned before use (`cleanVisionLabel`): punctuation is
stripped, whitespace collapsed, casing standardized, and the text is mapped
onto the canonical category list (with near-miss aliases like "plastic bottle!"
→ "Plastic Bottle"). The category's material keywords feed the rules engine, so
"Glass Jar" reliably lands in the Blue Bin and "Soft Plastic Wrapper" in the
Black Bin. Gemini returns no confidence score, so the provenance line shows
just the source for live hits (the simulated model keeps showing a score).

Enable it via `window.BinWise.config.googleVision` (e.g. in `js/main.js`):

```js
window.BinWise.config.googleVision = {
  apiKey: 'AIza…',           // required for live calls
  enabled: true,             // false → always use the simulated model
  // baseUrl defaults to gemini-2.0-flash generateContent; override to change
  // model or region: 'https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent'
};
```

CORS is already open for API-key calls (verified with the `X-Goog-Api-Key`
header). **Security note:** an embedded Google API key is fine for a demo/POC;
for production, proxy this call through a backend so the key never ships to
clients.

### 3. Rules (real Supabase REST API)

Create a `waste_rules` table (`name`, `keywords text[]`, `bin`, `note`), then
set the config once at boot (e.g. in `js/main.js`):

```js
window.BinWise.config.supabase = {
  url: 'https://YOUR-PROJECT.supabase.co',
  anonKey: 'YOUR-ANON-KEY',
};
```

Two paths use that config:

- **Boot-time dataset** — `BinWise.rules.initRules()` fetches
  `GET /rest/v1/waste_rules?select=*&limit=2000` with the standard
  `apikey`/`Authorization` headers and swaps the in-memory dataset. If it
  fails, the local Toronto dataset is used.
- **Per-scan lookup** — every barcode hit calls `BinWise.rules.lookupRule()`,
  which sends the OFF-extracted text (product name + packaging material)
  to Supabase as a PostgREST `or` filter — each word against `name.ilike.*…*`
  plus the full text against `keywords::text.ilike.*…*` — then scores the
  returned rows with the same keyword engine. Rows can therefore be named
  by item ("Nutella") or by material ("Plastic Bottle"). If the query fails
  or matches nothing, the app falls back to the boot-loaded dataset matcher,
  so scanning still resolves.

Suggested table: `waste_rules (id, name text, keywords text[], bin text,
note text, source text)`. The `bin` value maps to the three-color system
(`recycling` / `compost` / `garbage`; anything else becomes "Not sure").

---

## Extending the rule dataset

Add entries to `TORONTO_RULES` in `js/rules.js`:

```js
{ id: 'solo-cup', name: 'Plastic Solo Cup', keywords: ['solo cup', 'plastic party cup'],
  bin: 'garbage', note: 'Cups are recyclable but solo cups…', source: 'Toronto Waste Wizard' }
```

Matching is: exact rule-name match wins, then the longest keyword substring
match, then the coarse `category` hint, then the "Not sure" fallback.

---

## Production notes

- Tailwind is the vendored *Play CDN* build (see the console warning). It's
  perfect for a zero-build PWA; for a large production rollout, swap it for a
  compiled Tailwind stylesheet (same utility classes, no behavior change).
- **Important:** every class the app swaps at runtime must appear in
  `index.html` at load (the bin legend intentionally pins the header colors),
  because the vendored build only generates classes it sees — this is documented
  inline in `index.html` and `js/rules.js`.
- Regenerate icons after editing the design: `gcc tools/genicon.c -lz -o tools/genicon && ./tools/genicon`.
- Bump `VERSION` in `sw.js` whenever you deploy an update to force a cache refresh.
- Feedback (`js/feedback.js`): the shutter sound is synthesized with the Web
  Audio API, so there are no audio files to ship. Browsers only allow audio
  after a user gesture — the module unlocks the `AudioContext` on the first
  tap, so the very first detection may be silent but everything after is not.
  Haptics need `navigator.vibrate` (Android/Chrome); iOS Safari has no
  vibration API and skips it silently. To mute either channel, drop the
  `vibrate()` / `playShutter()` calls in `success()`.
