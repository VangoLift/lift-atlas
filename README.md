# Lift Atlas

**A standalone open-data project: 165 years of elevator patents, counted and drawn from public records.**

An interactive, static web exhibit built from the USPTO PatentsView final release (grant data 1976–2024) plus 18 curated landmark patents from 1861 to 2023. It has no backend, no runtime patent API, no first-party analytics dependency and no coupling to the VangoLift codebase or infrastructure.

> **Snapshot vs. title:** the “165 years” framing runs from Otis's 1861 patent to the current year (2026); the quantitative snapshot covers US grant years through 2024 and landmark patents through 2023.

- **Domain:** `https://atlas.vangolift.com/` — live on its own Cloudflare Worker (`lift-atlas`), a subdomain of `vangolift.com`, separate from the VangoLift site and repo.
- **Attribution:** footer line “An independent data project by VangoLift” linking back to `vangolift.com`.
- **Status:** **deployed** on 2026-12-18; Worker `lift-atlas` serving `./public` with custom domain `atlas.vangolift.com`; verified live on desktop + mobile.

## What is in the box

- **Hero** — 1861 Otis patent plate with plotter reveal animation, live dataset counts from `public/data/meta.json`.
- **Five-chapter scrollytelling** — sticky chart pinned while chapters scroll; chapter 1 is the curated pre-1976 prologue (eight landmark plates on a rail), chapters 2–5 are data stories for 1976–1989, 1990–2009, 2010–2019 and 2020–2024.
- **Explorer** — stacked area chart by theme, decade filter, count/share metric switch, theme toggles, hover + keyboard-read tooltips, copyable URL state (`?view=…&metric=share&themes=…`), PNG poster export, accessible data table and CSV/JSON downloads.
- **Landmarks** — 18 plates filterable by theme and era; dialog with zoom controls, previous/next, keyboard/Escape support, deep links (`#plate-otis-1861`) and full source links.
- **Method & downloads** — data scope, limits, DOI, CSV/JSON and methodology Markdown.
- **Mobile-first responsive + reduced-motion fallback.**

## Quick start

```bash
pnpm install
pnpm dev          # http://127.0.0.1:4318/ (dependency-free Node static server)
```

The site is plain static HTML/CSS/ES modules — no bundler or framework. `public/data/*`, drawings (`public/assets/patents/`), fonts and the OG image are pre-generated and kept in the repo, so no network is needed to run it.

```bash
pnpm test         # data invariants + Playwright UI tests (uses /usr/bin/google-chrome)
pnpm verify       # full verification gate, log written to .opencode/verify/verify.log
```

Set `CHROME_PATH=/path/to/chrome` if Chrome is not at `/usr/bin/google-chrome`.

## Project layout

```
content/
  milestones.json        curated 18 landmark patents (copy, sources, themes, chapters)
  patent-assets.json     parsed Google Patents titles/dates and local drawing metadata
docs/
  methodology.md         full counting rules, limitations, licences, reproducibility
public/
  index.html             single static page (all sections)
  styles.css             editorial "industrial archive × data journalism" design system
  js/charts.js           dependency-free SVG stacked-area chart helpers
  js/app.js              data boot, story scroll spy, explorer, modal, poster export
  data/                  generated snapshot: meta, aggregates, milestones, annual CSV, methodology
  assets/patents/        18 cleaned WebP patent sheets (1400px wide)
  assets/fonts/          self-hosted Fraunces / IBM Plex Sans / IBM Plex Mono woff2
  og/cover.png           1200×630 social card
  robots.txt, sitemap.xml, 404.html, _headers, favicon.svg
scripts/
  download-data.mjs      fetch 5 Zenodo tables (~1.1 GB) and verify md5 checksums
  build-data.mjs         offline pipeline: CPC filter → metadata join → aggregates → JSON/CSV
  fetch-patents.mjs      fetch landmark patent pages/drawings, clean borders, convert WebP
  build-og.mjs           render public/og/cover.png in headless Chrome
  serve.mjs              small local static server
  verify.mjs             static/data/UI/deploy-dry-run verification gate
tests/
  data.test.mjs          invariants (totals, themes, decades, story numbers, CSV, plates)
  ui.test.mjs            Playwright interactions, mobile, keyboard, reduced motion, screenshots
wrangler.jsonc           Cloudflare Workers static-assets deployment (assets-only, 404-page)
```

## Data pipeline

Raw inputs come from the USPTO PatentsView final metadata release on Zenodo ([10.5281/zenodo.15783125](https://doi.org/10.5281/zenodo.15783125), data through 2024-12-31). The PatentsView API is not used because legacy endpoints were retired and the new keys/migration are unstable.

```bash
pnpm data:download     # ~1.1 GB into .cache/raw/, md5 verified against Zenodo
pnpm data:build        # writes public/data/* ; filtered caches live in .cache/work/
pnpm build             # data:build + og:build (requires .cache/raw + .cache/work or a full re-scan)
```

Pipeline rules (see `docs/methodology.md` for the complete version):

- US grants with current CPC **B66B 1/00–19/00**; escalator groups 21–31 excluded → **7,548 patents, 1976–2024**.
- Primary theme = theme of first-listed elevator CPC subgroup → five themes, totals sum exactly.
- Major brands normalised to parent names; other organisations kept as separated named entities; assignee counts overlap across co-assignees.
- 18 curated landmark patents are separate from the totals; 7 pre-date 1976 and 11 sit inside the data era.

## Deploying (standalone Cloudflare Worker)

`wrangler.jsonc` configures an assets-only Worker serving `./public` with a custom 404 page and the custom-domain route `atlas.vangolift.com`.

```bash
pnpm exec wrangler login
pnpm verify                         # data build + tests + dry-run
pnpm exec wrangler deploy           # deploys Worker "lift-atlas" + attaches atlas.vangolift.com
```

The custom domain is declared in `wrangler.jsonc` (`routes[].custom_domain: true`) and was attached by `wrangler deploy`. If the domain ever changes, update `public/index.html` (canonical, OG/Twitter URLs, JSON-LD), `public/robots.txt`, `public/sitemap.xml`, `scripts/build-og.mjs`, and then run `pnpm og:build && pnpm exec wrangler deploy` together.

## Data refresh / editorial maintenance

- Quarterly or when a newer PatentsView/ODP release is available: update the source files/DOI in `scripts/download-data.mjs` and `docs/methodology.md`, run `pnpm data:download && pnpm build`, update any hard-coded story figures in `public/index.html` + `tests/data.test.mjs`, and regenerate the OG card.
- When adding/replacing a landmark: edit `content/milestones.json`, run `HTTPS_PROXY=http://127.0.0.1:7890 pnpm assets:fetch` if the drawing is new (direct Google access works in some networks; the proxy env var is read by the script), then `pnpm data:build`.
- Update `tests/data.test.mjs` for intentionally changed totals; the tests enforce internal consistency and fail on accidental drift.

## Known gaps / limits

- US grants only; pre-1976 has curated landmarks, not aggregate series. Worldwide coverage (e.g. BigQuery Google Patents Public Data) was not used because no Google Cloud billing/auth was available in this environment.
- The site itself ships no third-party scripts; Cloudflare may inject its own Web Analytics beacon on the proxied zone.
- No RSS/newsletter or v2 company-race/diptych interfaces yet.
- Assignee and CPC edge cases are documented in `docs/methodology.md`; the analysis is a data portrait, not legal or investment advice.

## Licence / credits

- Source: USPTO / PatentsView final release via Zenodo, DOI 10.5281/zenodo.15783125.
- Atlas aggregates and charts: CC BY 4.0 — attribution to *Lift Atlas* appreciated.
- Site copy and design: © Lift Atlas / VangoLift.
- Patent drawings: public-record sheets fetched from Google Patents, credited per plate.
- Not affiliated with any patent office, standards body or elevator manufacturer.
