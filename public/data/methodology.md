# Lift Atlas — methodology

*Deployed at: `https://atlas.vangolift.com/` — a subdomain of `vangolift.com` (standalone Cloudflare Worker, separate from the VangoLift site).*

## 1. What the statistical series is

- **Universe:** US granted patents whose *current* Cooperative Patent Classification (CPC) includes at least one elevator subgroup under **B66B 1/00–19/00**.
- **Excluded:** escalator and moving-walkway groups **B66B 21/00–31/00** (and B66B 2023/* indexing codes). Patents classified only in those groups are not counted.
- **Counting unit:** one granted patent, counted once.
- **Time axis:** grant year (`patent_date`), **1976–2024**.
- **Snapshot:** USPTO PatentsView final metadata release with data through **31 December 2024**, distributed via Zenodo record [10.5281/zenodo.15783125](https://doi.org/10.5281/zenodo.15783125).
- **Result:** **7,548** granted patents. Annual totals run 1976–2024 continuously (49 years).

This is a **US grants** series. It is not a worldwide filing count, not an application count, and not a pre-1976 historical census.

## 2. How themes are assigned

CPC subgroup titles come from the official CPC scheme for B66B (USPTO / WIPO). Each elevator subgroup maps to exactly one theme:

| Theme key | Label | CPC subgroups | Patents (1976–2024) |
|---|---|---|---:|
| `control` | Control & signalling | B66B 1/00, 3/00, 2201/* | 2,512 |
| `safety` | Safety & braking | B66B 5/00 | 1,484 |
| `doors` | Doors & gates | B66B 13/00 | 709 |
| `drive` | Drive, ropes & hoistway | B66B 7/00, 11/00, 15/00, 17/00, 19/00 | 2,029 |
| `types` | Lift types & layouts | B66B 9/00, 20/00, 2009/* | 814 |
| **Total** | | | **7,548** |

A patent can carry several CPC codes and therefore several themes. For the stacked chart every patent is counted in **one primary theme**: the theme of the first-listed elevator CPC subgroup (lowest `cpc_sequence` in `g_cpc_current`). Inside that subgroup's theme, all elevator CPC codes decide whether a patent belongs to the universe. Because of this rule the primary-theme totals add up exactly to the annual totals.

Subgroup titles referenced (from the CPC B66B scheme):

- 1/00 Control systems of elevators in general
- 3/00 Applications of devices for indicating or signalling operating conditions of elevators
- 5/00 Applications of checking, fault-correcting, or safety devices in elevators
- 7/00 Other common features of elevators
- 9/00 Kinds or types of lifts in, or associated with, buildings or other structures
- 11/00 Main component parts of lifts in, or associated with, buildings or other structures
- 13/00 Doors, gates, or other apparatus controlling access to, or exit from, cages or lift well landings
- 15/00 Main component parts of mining-hoist winding devices
- 17/00 Hoistway equipment
- 19/00 Mining-hoist operation
- 20/00 Elevators not provided for in groups B66B 1/00–19/00
- 2201/* Aspects of control systems of elevators
- 2009/* Indexing codes for kinds or types of lifts (e.g. ganged elevators)

## 3. Assignees and geography

- Assignee records come from `g_assignee_disambiguated`. A patent counts for a company if it is named as **any** assignee on that patent; counts can therefore overlap between companies and sum to more than the patent total.
- Selected major groups are mapped to parent brands:
  - **Otis** — any organisation containing "Otis"
  - **Schindler** — Schindler or Inventio AG
  - **KONE** — any organisation containing "Kone"
  - **TK Elevator** — thyssenkrupp / TK Elevator / TKE entities
  - **Mitsubishi Electric** — Mitsubishi entities (including research labs)
  - **Hitachi**, **Fujitec**, **Hyundai Elevator**, **Toshiba**
- Every other named organisation is kept as a separate organisation with only conservative casing cleanup. They are not treated as an innovation ranking: counts reflect company size, filing strategy and subsidiary structure.
- Assignee country uses the first assignee row's disambiguated location (`g_location_disambiguated`). It describes assignee location, not where the invention was made. 38 countries appear; the top four are US (39%), JP (15%), CH (14%) and FI (11%).

## 4. Landmark patents (curated)

The 18 landmark plates are **curated** and are not part of the 7,548 totals.

- Seven early landmarks (1861–1897) predate the open statistical series and come from individual public patent records (Google Patents) plus secondary sources listed on each plate.
- Eleven landmarks fall inside 1976–2024 and were selected from the downloaded PatentsView grant records by title/assignee/theme for the story (linear-motor counterweight, destination dispatch, AI dispatcher, rope-climbing, MRL, brake-current monitoring, multi-car zoning, ropeless high-rise, predictive calls, ML upgrade assistant, autonomous car mover).
- Patent titles and dates were checked against Google Patents records at build time (`content/patents-assets.json` stores the parsed page title/date for verification).
- Drawings: patent sheets downloaded once from Google Patents' public image URLs, trimmed/cleaned of archive scan borders, resized to 1400px wide and converted to WebP. They are stored locally in `public/assets/patents/` so the running site makes no external image requests. Patent drawings are public-record documents; credit is shown in every plate modal.

## 5. Known limitations

1. **US only.** Non-US filings (EP, WO, CN, JP, KR, etc.) are absent from the series.
2. **1976 start.** The PatentsView grant tables start in 1976; pre-1976 history is curated only and gives no aggregate counts, themes or rankings.
3. **CPC assignment** happens after grant and is imperfect. A patent straddling themes is counted in one primary theme. Older records are less consistently classified than modern ones.
4. **Grant year lag.** Recent grant years do not include applications still pending; 2020s figures cover grant years 2020–2024 only (five years), while the 1970s cover 1976–1979 only (four years).
5. **Assignee normalisation** is only manual for the named major groups; other organisations may have variant names or subsidiaries that stay separate. Counts overlap across co-assignees and are not a ranking of innovation.
6. **No legal status.** The data describe published patent records, not whether a patent is currently in force, valid or enforceable. Nothing here is legal advice.

## 6. Reproducibility

```bash
pnpm data:download   # fetch five Zenodo tables (~1.1 GB) + verify md5
pnpm data:build      # filter CPC B66B, join, aggregate -> public/data/*
pnpm assets:fetch    # re-fetch landmark patent drawings (needs Google Patents access; proxy supported)
pnpm og:build        # rebuild public/og/cover.png from current meta snapshot
```

Generated outputs in `public/data/` are committed/kept in the repository so the site can be served without the raw 1 GB cache. Filtered intermediate tables are cached in `.cache/work/` (ignored). Delete `.cache/work` to force a full re-scan of the raw archives.

The data pipeline is offline-only; at runtime the browser reads **three** static JSON files (`meta.json`, `aggregates.json`, `milestones.json`); the CSV and this methodology are download-only. There are no server-side functions, databases or runtime calls to patent offices. `aggregates.json` exposes the complete organisation and country aggregates and complete per-decade assignee lists used by the explorer.

## 7. Licences and attribution

- Source tables: U.S. Patent and Trademark Office / PatentsView final release via Zenodo (public-domain U.S. Government work; cite the DOI above).
- Aggregated data and charts produced here: CC BY 4.0 — attribution to *Lift Atlas* appreciated.
- Patent drawings: public-record images fetched from Google Patents, credited per plate.
- Site copy and design: © Lift Atlas / VangoLift; not affiliated with any patent office, standards body or elevator manufacturer.

## 8. Static browse pages and sitemap

`scripts/build-pages.mjs` renders 41 static HTML pages from the same snapshot, in addition to the interactive Atlas home page:

- `/decades/` hub and six `/decades/<key>/` pages (totals, yearly averages, theme mix, leading assignees, landmark plates in the decade).
- `/themes/` hub and five `/themes/<key>/` pages (counts, share, peak year, decade trend, top assignees, landmarks, single-theme SVG chart).
- `/companies/` hub and profiles for every organisation with at least 100 grants (`/companies/<slug>/`: 8 profiles at this snapshot). Each profile includes its yearly counts, theme mix, decade breakdown, peak year and linked landmark patents. Assignee counting and brand mapping rules are the same as section 3; counts overlap across co-assignees.
- `/patents/` hub and 18 `/patents/<slug>/` pages (patent drawing, story, why-it-matters, details, source links, theme/decade/company links). These curated pages explicitly state that the 18 plates are not counted in the statistical totals.

Every generated page has one `<h1>`, a unique title and meta description, a self-referencing canonical URL under `https://atlas.vangolift.com`, Open Graph/Twitter metadata, JSON-LD (`BreadcrumbList`, `WebPage`, plus `Article` or `ProfilePage` where applicable) and root-relative internal links. Charts are pre-rendered inline SVG (no client JavaScript is loaded on these pages). `public/sitemap.xml` is rewritten with the home page plus all 41 static routes (42 URLs); `robots.txt` points to it. Tests in `tests/pages.test.mjs` assert metadata uniqueness, canonical URLs, JSON-LD parsing, link resolution, sitemap parity and computed figures on representative pages.
