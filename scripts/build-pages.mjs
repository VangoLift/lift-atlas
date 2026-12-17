#!/usr/bin/env node
/**
 * Generate static, crawlable browse pages from the Atlas data snapshot:
 *   /decades/            + /decades/<decade>/
 *   /themes/             + /themes/<theme>/
 *   /companies/          + /companies/<slug>/   (named organisations with >=100 grants)
 *   /patents/            + /patents/<slug>/     (18 curated landmark plates)
 * Also rewrites public/sitemap.xml with every route.
 *
 * Each page is plain server-rendered HTML with the same design system as the
 * main Atlas, an inline static SVG chart where useful, unique title/description,
 * canonical URL, Open Graph metadata, JSON-LD breadcrumbs and internal links.
 * No client JavaScript is needed on these pages.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stackedAreaMarkup, numberFormat } from "../public/js/charts.js";

const root = join(import.meta.dirname, "..");
const pub = join(root, "public");
const meta = JSON.parse(readFileSync(join(pub, "data", "meta.json"), "utf8"));
const aggregates = JSON.parse(readFileSync(join(pub, "data", "aggregates.json"), "utf8"));
const milestones = JSON.parse(readFileSync(join(pub, "data", "milestones.json"), "utf8"));
const BASE = "https://atlas.vangolift.com";
const FIRST_YEAR = meta.totals.firstYear;
const LAST_YEAR = meta.totals.lastYear;
const TOTAL = meta.totals.patents;
const GENERATED_DATE = meta.generatedAt.slice(0, 10);
const themes = meta.themes;
const themeByKey = new Map(themes.map((t) => [t.key, t]));
const profiles = aggregates.companies.profiles || {};
const profileBySlug = new Map(Object.values(profiles).map((p) => [p.slug, p]));

const fmt = (n) => numberFormat.format(n);
const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const pct = (part, whole, digits = 1) => (whole ? ((part / whole) * 100).toFixed(digits) : "0.0") + "%";

function clip(text, max = 150) {
  const clean = String(text).replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1).replace(/\s+\S*$/, "…").trimEnd() + (clean.slice(0, max - 1).endsWith("…") ? "" : "");
}

const PATENT_SLUG = (m) => m.number.toLowerCase().replaceAll(",", "").replace(/\s+/g, "-");
const patentPath = (m) => `/patents/${PATENT_SLUG(m)}/`;
const decadePagePath = (d) => `/decades/${d.key}/`;
const themePagePath = (key) => `/themes/${key}/`;
const companyPagePath = (profile) => `/companies/${profile.slug}/`;

function decadeWindow(d) {
  return { start: Math.max(d.start, FIRST_YEAR), end: Math.min(d.end, LAST_YEAR) };
}
function isPartialDecade(d) {
  return d.start < FIRST_YEAR || d.end > LAST_YEAR;
}
function decadeLabel(d) {
  return isPartialDecade(d) ? `${d.key} (${decadeWindow(d).start}–${decadeWindow(d).end})` : d.key;
}
function decadeForYear(year) {
  if (year < FIRST_YEAR || year > LAST_YEAR) return null;
  const start = Math.floor(year / 10) * 10;
  return aggregates.decades.find((d) => d.start === start) || null;
}
function milestoneCompanyProfile(m) {
  if (!m.company) return null;
  return profiles[m.company] || null;
}
function topOf(entries, selector = (x) => x) {
  return [...entries].sort((a, b) => selector(b) - selector(a))[0];
}

/* ── shared layout ──────────────────────────────────────────────────────── */

const brandMark = `<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true"><rect x="3" y="3" width="26" height="26" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M16 7v18M11.5 11.5 16 7l4.5 4.5M11.5 20.5 16 25l4.5-4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function header(active) {
  const nav = [
    ["decades", "Decades", "/decades/"],
    ["themes", "Themes", "/themes/"],
    ["companies", "Companies", "/companies/"],
    ["patents", "Patents", "/patents/"],
  ];
  return `<header class="site-header">
  <div class="header-inner">
    <a class="brand" href="/" aria-label="Lift Atlas home">
      ${brandMark}
      <span class="brand-text">Lift <em>Atlas</em></span>
    </a>
    <nav class="site-nav" aria-label="Atlas sections">
      ${nav.map(([key, label, href]) => `<a href="${href}"${active === key ? ' class="is-current" aria-current="page"' : ""}>${label}</a>`).join("\n      ")}
    </nav>
    <span class="snapshot-pill" title="Latest grant year in the open dataset"><span class="pulse-dot" aria-hidden="true"></span>Data · 2024</span>
  </div>
</header>`;
}

function footer() {
  return `<footer class="site-footer">
  <div class="container footer-inner">
    <div class="footer-brand">
      ${brandMark}
      <div>
        <p class="footer-title">Lift Atlas</p>
        <p class="footer-sub">An independent data project by <a href="https://vangolift.com/" target="_blank" rel="noopener">VangoLift</a>.</p>
      </div>
    </div>
    <nav class="footer-browse" aria-label="Browse Lift Atlas">
      <a href="/decades/">By decade</a>
      <a href="/themes/">By theme</a>
      <a href="/companies/">By company</a>
      <a href="/patents/">By patent</a>
    </nav>
    <p class="footer-fine">Built from public patent records. Not affiliated with any patent office, standards body or elevator manufacturer. Data snapshot 31 Dec 2024 · aggregates CC BY 4.0 · patent drawings public-record/PD.</p>
  </div>
</footer>`;
}

function breadcrumbHtml(crumbs) {
  const trail = [{ name: "Atlas", path: "/" }, ...crumbs];
  return `<nav class="breadcrumbs" aria-label="Breadcrumb">
    ${trail
      .map((c, i) => {
        const sep = i < trail.length - 1 ? ' <span class="sep" aria-hidden="true">/</span>' : "";
        const label = i === trail.length - 1 ? `<span aria-current="page">${esc(c.name)}</span>` : `<a href="${c.path}">${esc(c.name)}</a>`;
        return `${label}${sep}`;
      })
      .join("\n    ")}
  </nav>`;
}

function themePill(theme, { link = false, style = "" } = {}) {
  const inner = `<i style="--c:${theme.color}"></i>${esc(theme.label)}`;
  if (link) return `<a class="theme-pill" href="${themePagePath(theme.key)}" style="${style}">${inner}</a>`;
  return `<span class="theme-pill" style="${style}">${inner}</span>`;
}

function companyMarkup(name) {
  const profile = profiles[name];
  return profile ? `<a href="${companyPagePath(profile)}">${esc(name)}</a>` : esc(name);
}

function pageHtml({
  route,
  title,
  description,
  active,
  crumbs,
  ogType = "article",
  body,
  extraJsonLd = [],
  noindex = false,
}) {
  description = clip(description, 158);
  const canonical = `${BASE}${route}`;
  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [{ name: "Atlas", path: "/" }, ...crumbs].map((c, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: c.name,
      item: `${BASE}${c.path}`,
    })),
  };
  const webpageLd = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: title,
    description,
    url: canonical,
    inLanguage: "en",
    isPartOf: { "@type": "WebSite", name: "Lift Atlas", url: `${BASE}/` },
    dateModified: GENERATED_DATE,
    publisher: { "@type": "Organization", name: "Lift Atlas" },
  };
  const jsonLd = [breadcrumbLd, webpageLd, ...extraJsonLd]
    .map((data) => `<script type="application/ld+json">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>`)
    .join("\n    ");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(description)}" />
    ${noindex ? '<meta name="robots" content="noindex, nofollow" />' : '<meta name="robots" content="index, follow" />'}
    <link rel="canonical" href="${canonical}" />
    <meta name="theme-color" content="#f2eee4" />
    <meta property="og:type" content="${ogType}" />
    <meta property="og:site_name" content="Lift Atlas" />
    <meta property="og:title" content="${esc(title)}" />
    <meta property="og:description" content="${esc(description)}" />
    <meta property="og:url" content="${canonical}" />
    <meta property="og:image" content="${BASE}/og/cover.png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${esc(title)}" />
    <meta name="twitter:description" content="${esc(description)}" />
    <meta name="twitter:image" content="${BASE}/og/cover.png" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="preload" as="font" type="font/woff2" href="/assets/fonts/fraunces-600.woff2" crossorigin />
    <link rel="stylesheet" href="/assets/fonts/fonts.css" />
    <link rel="stylesheet" href="/styles.css" />
    <link rel="stylesheet" href="/pages.css" />
    ${jsonLd}
  </head>
  <body class="subpage">
    <a class="skip-link" href="#main">Skip to content</a>
    ${header(active)}
    <main id="main" class="page-main">
      <div class="page-container">
        ${breadcrumbHtml(crumbs)}
        ${body}
      </div>
    </main>
    ${footer()}
  </body>
</html>
`;
}

function writePage(route, html, priority = 0.6) {
  const clean = route.replace(/^\//, "").replace(/\/$/, "");
  const dir = join(pub, clean);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.html"), html);
  sitemapEntries.push({ loc: `${BASE}${route}`, priority });
}

const sitemapEntries = [];

function chartBlock({ label, inner, captionLeft, captionRight }) {
  return `<div class="chart-frame">
          <div class="chart-scroll">
            <svg class="page-chart" viewBox="0 0 1000 420" width="1000" height="420" role="img" aria-label="${esc(label)}" xmlns="http://www.w3.org/2000/svg">${inner}</svg>
          </div>
          <div class="chart-caption"><span>${esc(captionLeft)}</span><span>${esc(captionRight)}</span></div>
        </div>`;
}

function statBlock(label, value, small = "", word = false) {
  return `<div class="stat-block">
            <span class="readout-label">${esc(label)}</span>
            <strong${word ? ' class="stat-word"' : ""}>${esc(value)}</strong>
            ${small ? `<small>${esc(small)}</small>` : ""}
          </div>`;
}

function landmarkNavCard(m) {
  const theme = themeByKey.get(m.theme);
  return `<a class="nav-card" href="${patentPath(m)}">
          <div class="nav-card-top"><span>${esc(m.number)}</span><span>${esc(m.year)}</span></div>
          <h3>${esc(m.title)}</h3>
          <p>${esc(clip(m.story, 150))}</p>
          <div class="nav-card-foot"><span>${esc(theme?.label || m.theme)}</span><span class="nav-card-arrow">Open plate →</span></div>
        </a>`;
}

function landmarkCards(items) {
  if (items.length === 0) {
    return `<p class="section-note">No curated landmark plate falls in this selection. <a href="/patents/">Browse all 18 landmark patents →</a></p>`;
  }
  return `<div class="card-grid">${items.map(landmarkNavCard).join("\n")}</div>`;
}

function footerCta({ title, text, primaryHref, primaryLabel, secondaryHref = "/patents/", secondaryLabel = "Browse landmark patents" }) {
  return `<div class="page-cta">
        <div>
          <h2>${esc(title)}</h2>
          <p>${esc(text)}</p>
        </div>
        <div class="page-cta-actions">
          <a class="btn btn-primary" href="${primaryHref}">${esc(primaryLabel)}</a>
          <a class="btn btn-outline" href="${secondaryHref}">${esc(secondaryLabel)}</a>
        </div>
      </div>`;
}

/* ══════════════════════════════════════════════════════════════════════════
   Hubs
   ══════════════════════════════════════════════════════════════════════════ */

function buildDecadesHub() {
  const cards = aggregates.decades
    .map((d) => {
      const win = decadeWindow(d);
      const rows = aggregates.years.filter((y) => y.year >= win.start && y.year <= win.end);
      const avg = Math.round(rows.reduce((s, y) => s + y.total, 0) / rows.length);
      const topTheme = topOf(Object.entries(d.themes), ([k]) => d.themes[k])[0];
      return `<a class="nav-card" href="${decadePagePath(d)}">
          <div class="nav-card-top"><span>${esc(decadeLabel(d))}</span><span>${esc(themeByKey.get(topTheme).short)}</span></div>
          <span class="nav-card-big">${fmt(d.total)}</span>
          <p>US elevator grants · ${fmt(avg)} a year<br />Top assignee: ${companyMarkup(d.topCompanies[0]?.name || "—")}</p>
          <div class="nav-card-foot"><span>Open decade</span><span class="nav-card-arrow">→</span></div>
        </a>`;
    })
    .join("\n");

  const body = `<header class="page-hero">
        <div class="page-hero-copy">
          <p class="eyebrow">Browse <span class="dot">·</span> Decades</p>
          <h1>Elevator patents by decade.</h1>
          <p class="page-lede">Six slices of the US elevator patent record, 1976–2024: how many grants were issued each decade, where they concentrated by technology, and which assignees led the count.</p>
        </div>
      </header>
      <div class="stat-strip">
        ${statBlock("US grants in the series", fmt(TOTAL), `${FIRST_YEAR}–${LAST_YEAR}`)}
        ${statBlock("Decades covered", String(aggregates.decades.length), "1970s* and 2020s† are partial")}
        ${statBlock("Peak decade", "2010s", "2,335 grants")}
        ${statBlock("Largest theme", "Control & signalling", `${fmt(meta.totals.themes.control)} grants overall`)}
      </div>
      <section class="page-section">
        <div class="page-section-head">
          <h2>Pick a decade</h2>
          <a class="btn btn-small btn-outline" href="/">Open the interactive Atlas</a>
        </div>
        <div class="card-grid card-grid-2">${cards}</div>
        <p class="section-note">* The open series begins in 1976, so the 1970s cover 1976–1979 only. † The snapshot ends in 2024, so the 2020s cover 2020–2024 only. Counted by patent grant year; US granted patents with CPC B66B 1/00–19/00, escalators excluded.</p>
      </section>
      <div class="related-block">
        <h2>Other ways to browse</h2>
        <div class="card-grid">
          <a class="nav-card" href="/themes/"><div class="nav-card-top"><span>Browse</span><span>5 themes</span></div><h3>By technology theme</h3><p>Control, safety, doors, drive and lift types.</p><div class="nav-card-foot"><span>Open themes</span><span class="nav-card-arrow">→</span></div></a>
          <a class="nav-card" href="/companies/"><div class="nav-card-top"><span>Browse</span><span>8 profiles</span></div><h3>By company</h3><p>Otis, Schindler, KONE and the other leading assignees.</p><div class="nav-card-foot"><span>Open companies</span><span class="nav-card-arrow">→</span></div></a>
          <a class="nav-card" href="/patents/"><div class="nav-card-top"><span>Browse</span><span>18 plates</span></div><h3>By landmark patent</h3><p>From Otis's 1861 safety brake to 2023 software patents.</p><div class="nav-card-foot"><span>Open patents</span><span class="nav-card-arrow">→</span></div></a>
        </div>
      </div>`;

  writePage(
    "/decades/",
    pageHtml({
      route: "/decades/",
      title: "Elevator patents by decade, 1976–2024 — Lift Atlas",
      description:
        "US elevator patent grants by decade: totals, yearly averages, leading technologies and assignees from 1976 to 2024, from Lift Atlas open data.",
      active: "decades",
      ogType: "website",
      crumbs: [{ name: "Decades", path: "/decades/" }],
      body,
      extraJsonLd: [{ "@context": "https://schema.org", "@type": "CollectionPage", name: "Elevator patents by decade", url: `${BASE}/decades/` }],
    }),
    0.8,
  );
}

function buildThemeHub() {
  const cards = themes
    .map((theme) => {
      const themeTotal = meta.totals.themes[theme.key];
      const peakRow = topOf(aggregates.years, (y) => y.themes[theme.key]);
      return `<a class="nav-card" href="${themePagePath(theme.key)}">
          <div class="nav-card-top"><span style="color:${theme.color}">● ${esc(theme.short)}</span><span>${pct(themeTotal, TOTAL)}</span></div>
          <span class="nav-card-big">${fmt(themeTotal)}</span>
          <h3 style="font-size:20px">${esc(theme.label)}</h3>
          <p>${esc(clip(theme.description, 120))}</p>
          <div class="nav-card-foot"><span>Peak year ${peakRow.year}</span><span class="nav-card-arrow">→</span></div>
        </a>`;
    })
    .join("\n");

  const body = `<header class="page-hero">
        <div class="page-hero-copy">
          <p class="eyebrow">Browse <span class="dot">·</span> Themes</p>
          <h1>Five themes in one hoistway.</h1>
          <p class="page-lede">Every US elevator patent in the 1976–2024 series is assigned one primary theme from its first-listed CPC subgroup. Pick a theme to see its trend, top assignees and landmark patents.</p>
        </div>
      </header>
      <div class="stat-strip">
        ${statBlock("Total US grants", fmt(TOTAL), "1976–2024")}
        ${statBlock("Themes", String(themes.length), "Mutually exclusive primary theme")}
        ${statBlock("Largest theme", "Control & signalling", `${fmt(meta.totals.themes.control)} grants`)}
        ${statBlock("Second largest", "Drive, ropes & hoistway", `${fmt(meta.totals.themes.drive)} grants`)}
      </div>
      <section class="page-section">
        <div class="page-section-head">
          <h2>Pick a theme</h2>
          <a class="btn btn-small btn-outline" href="/">Open the interactive Atlas</a>
        </div>
        <div class="card-grid card-grid-2">${cards}</div>
        <p class="section-note">Theme = the theme of the first-listed elevator CPC subgroup (lowest CPC sequence), so the five theme totals add up to all ${fmt(TOTAL)} granted patents. Escalator and moving-walkway groups are excluded.</p>
      </section>
      <div class="related-block">
        <h2>Other ways to browse</h2>
        <div class="card-grid">
          <a class="nav-card" href="/decades/"><div class="nav-card-top"><span>Browse</span><span>6 decades</span></div><h3>By decade</h3><p>How grant counts and technology mixes shifted from 1976 to 2024.</p><div class="nav-card-foot"><span>Open decades</span><span class="nav-card-arrow">→</span></div></a>
          <a class="nav-card" href="/companies/"><div class="nav-card-top"><span>Browse</span><span>8 profiles</span></div><h3>By company</h3><p>The assignees behind the patents, normalised to major brands.</p><div class="nav-card-foot"><span>Open companies</span><span class="nav-card-arrow">→</span></div></a>
          <a class="nav-card" href="/patents/"><div class="nav-card-top"><span>Browse</span><span>18 plates</span></div><h3>By landmark patent</h3><p>Curated invention stories with original drawings and patent records.</p><div class="nav-card-foot"><span>Open patents</span><span class="nav-card-arrow">→</span></div></a>
        </div>
      </div>`;

  writePage(
    "/themes/",
    pageHtml({
      route: "/themes/",
      title: "Elevator patent themes, 1976–2024 — Lift Atlas",
      description:
        "Explore elevator patents by technology: control & signalling, safety & braking, doors, drive and lift types — counts, trends, assignees and landmark patents.",
      active: "themes",
      ogType: "website",
      crumbs: [{ name: "Themes", path: "/themes/" }],
      body,
      extraJsonLd: [{ "@context": "https://schema.org", "@type": "CollectionPage", name: "Elevator patent themes", url: `${BASE}/themes/` }],
    }),
    0.8,
  );
}

function buildCompaniesHub() {
  const profileList = Object.values(profiles).sort((a, b) => b.count - a.count);
  const cards = profileList
    .map((p) => {
      const topThemeKey = topOf(Object.entries(p.themes), ([k]) => p.themes[k])[0];
      return `<a class="nav-card" href="${companyPagePath(p)}">
          <div class="nav-card-top"><span>Assignee profile</span><span>${pct(p.count, TOTAL)}</span></div>
          <span class="nav-card-big">${fmt(p.count)}</span>
          <h3 style="font-size:22px">${esc(p.name)}</h3>
          <p>Top theme: ${esc(themeByKey.get(topThemeKey).label)}<br />Peak year: ${p.peakYear ?? "—"}${p.peakCount ? ` (${fmt(p.peakCount)})` : ""}</p>
          <div class="nav-card-foot"><span>Open profile</span><span class="nav-card-arrow">→</span></div>
        </a>`;
    })
    .join("\n");

  const tableRows = aggregates.companies.overall
    .slice(0, 25)
    .map((c, i) => {
      const profile = profiles[c.name];
      return `<tr>
            <td class="rank">${String(i + 1).padStart(2, "0")}</td>
            <th scope="row">${profile ? `<a href="${companyPagePath(profile)}">${esc(c.name)}</a>` : esc(c.name)}</th>
            <td class="num">${fmt(c.count)}</td>
            <td class="num">${pct(c.count, TOTAL)}</td>
            <td class="num">${profile ? "Profile →" : "—"}</td>
          </tr>`;
    })
    .join("\n");

  const body = `<header class="page-hero">
        <div class="page-hero-copy">
          <p class="eyebrow">Browse <span class="dot">·</span> Companies</p>
          <h1>Who patents the elevator?</h1>
          <p class="page-lede">Otis, Schindler, KONE, Mitsubishi Electric and the other most frequent assignees in the 1976–2024 US grant record. Selected major brands are normalised across subsidiaries; every other organisation stays as named in the disambiguated source.</p>
        </div>
      </header>
      <div class="stat-strip">
        ${statBlock("Organisations in the data", fmt(meta.totals.organizations), "named organisations")}
        ${statBlock("With detailed profiles", String(profileList.length), "≥ 100 grants each")}
        ${statBlock("Top assignee", "Otis", `${fmt(profiles.Otis.count)} grants (${pct(profiles.Otis.count, TOTAL)})`)}
        ${statBlock("Countries represented", String(meta.totals.countriesSeen), "first-assignee locations")}
      </div>
      <section class="page-section">
        <div class="page-section-head">
          <h2>Company profiles</h2>
          <a class="btn btn-small btn-outline" href="/">Open the interactive Atlas</a>
        </div>
        <div class="card-grid card-grid-2">${cards}</div>
        <p class="section-note">Profile threshold: organisations with at least 100 US elevator grants in 1976–2024. Major brand mappings: Inventio AG → Schindler; thyssenkrupp / TK Elevator entities → TK Elevator; Mitsubishi entities → Mitsubishi Electric; all Toshiba entities → Toshiba.</p>
      </section>
      <section class="page-section">
        <div class="page-section-head">
          <h2>More organisations</h2>
          <span class="mono-tag">Top 25 overall</span>
        </div>
        <div class="table-wrap">
          <table class="page-table">
            <thead><tr><th class="rank">#</th><th scope="col">Organisation</th><th class="num" scope="col">Patents</th><th class="num" scope="col">Share</th><th class="num" scope="col">Detail</th></tr></thead>
            <tbody>${tableRows}</tbody>
          </table>
        </div>
        <p class="section-note">A patent counts for every organisation named as an assignee, so counts overlap across co-assignees and can sum to more than ${fmt(TOTAL)}. Organisation totals are not an innovation ranking: they reflect company size, filing strategy and subsidiary structure. The full list of ${fmt(meta.totals.organizations)} organisations is in <a href="/data/aggregates.json" download>aggregates.json</a>.</p>
      </section>
      <div class="related-block">
        <h2>Other ways to browse</h2>
        <div class="card-grid">
          <a class="nav-card" href="/decades/"><div class="nav-card-top"><span>Browse</span><span>6 decades</span></div><h3>By decade</h3><p>Annual averages, leading themes and assignees by decade.</p><div class="nav-card-foot"><span>Open decades</span><span class="nav-card-arrow">→</span></div></a>
          <a class="nav-card" href="/themes/"><div class="nav-card-top"><span>Browse</span><span>5 themes</span></div><h3>By theme</h3><p>Control, safety, doors, drive and lift types in detail.</p><div class="nav-card-foot"><span>Open themes</span><span class="nav-card-arrow">→</span></div></a>
          <a class="nav-card" href="/patents/"><div class="nav-card-top"><span>Browse</span><span>18 plates</span></div><h3>By landmark patent</h3><p>Otis's 1861 safety brake and other hinge points.</p><div class="nav-card-foot"><span>Open patents</span><span class="nav-card-arrow">→</span></div></a>
        </div>
      </div>`;

  writePage(
    "/companies/",
    pageHtml({
      route: "/companies/",
      title: "Elevator patent assignees and companies — Lift Atlas",
      description:
        "US elevator patents by organisation, 1976–2024: Otis, Schindler, KONE, Mitsubishi Electric and more. Counts, shares, top themes and methodology notes.",
      active: "companies",
      ogType: "website",
      crumbs: [{ name: "Companies", path: "/companies/" }],
      body,
      extraJsonLd: [{ "@context": "https://schema.org", "@type": "CollectionPage", name: "Elevator patent assignees", url: `${BASE}/companies/` }],
    }),
    0.8,
  );
}

function buildPatentsHub() {
  const cards = milestones
    .map((m, i) => {
      const theme = themeByKey.get(m.theme);
      return `<a class="plate-card" href="${patentPath(m)}" data-theme="${esc(m.theme)}">
          <div class="plate-card-art">
            <img src="/${esc(m.drawing)}" width="${m.drawingWidth || 1400}" height="${m.drawingHeight || 2000}" loading="lazy" alt="${esc(m.drawingAlt)}" />
            <span class="plate-card-no">Plate ${String(i + 1).padStart(2, "0")}</span>
            <span class="plate-card-theme" style="--c:${theme.color}"><i></i>${esc(theme.short)}</span>
          </div>
          <div class="plate-card-body">
            <div class="plate-card-meta"><span>${esc(m.number)}</span><span>${esc(m.year)}</span></div>
            <h3>${esc(m.title)}</h3>
            <p>${esc(m.story)}</p>
            <div class="plate-card-foot"><span>Read plate</span><span>→</span></div>
          </div>
        </a>`;
    })
    .join("\n");

  const body = `<header class="page-hero">
        <div class="page-hero-copy">
          <p class="eyebrow">Browse <span class="dot">·</span> Landmark patents</p>
          <h1>Eighteen hinge points in elevator history.</h1>
          <p class="page-lede">Real drawings and patent records, from Otis's 1861 safety brake and the 19th-century race to automate doors to destination dispatch, ropeless designs and machine-learning support for today's connected lifts.</p>
        </div>
      </header>
      <div class="stat-strip">
        ${statBlock("Landmark plates", String(milestones.length), "Curated, each with a source record")}
        ${statBlock("Earliest patent", "US 31,128", "15 January 1861")}
        ${statBlock("Before 1976", "7", "Outside the statistical series")}
        ${statBlock("Data era", "11", "1976–2024, not counted in totals")}
      </div>
      <section class="page-section">
        <div class="page-section-head">
          <h2>All landmark patents</h2>
          <a class="btn btn-small btn-outline" href="/">Open the interactive Atlas</a>
        </div>
        <div class="plate-grid">${cards}</div>
        <p class="section-note">The 18 plates are a curated selection, separate from the ${fmt(TOTAL)} US elevator patents counted in the statistical series. Each page links to the patent record on Google Patents and lists any secondary sources used.</p>
      </section>
      <div class="related-block">
        <h2>Other ways to browse</h2>
        <div class="card-grid">
          <a class="nav-card" href="/themes/"><div class="nav-card-top"><span>Browse</span><span>5 themes</span></div><h3>By theme</h3><p>Control, safety, doors, drive and lift types in the data.</p><div class="nav-card-foot"><span>Open themes</span><span class="nav-card-arrow">→</span></div></a>
          <a class="nav-card" href="/decades/"><div class="nav-card-top"><span>Browse</span><span>6 decades</span></div><h3>By decade</h3><p>US grant counts 1976–2024, averaged per year.</p><div class="nav-card-foot"><span>Open decades</span><span class="nav-card-arrow">→</span></div></a>
          <a class="nav-card" href="/companies/"><div class="nav-card-top"><span>Browse</span><span>8 profiles</span></div><h3>By company</h3><p>Otis, Schindler, KONE, Mitsubishi Electric and more.</p><div class="nav-card-foot"><span>Open companies</span><span class="nav-card-arrow">→</span></div></a>
        </div>
      </div>`;

  writePage(
    "/patents/",
    pageHtml({
      route: "/patents/",
      title: "Landmark elevator patents, 1861–2023 — Lift Atlas",
      description:
        "Curated landmark elevator patents with drawings, stories and patent records — from Otis's 1861 safety brake to destination dispatch, ropeless designs and machine-learning patents.",
      active: "patents",
      ogType: "website",
      crumbs: [{ name: "Patents", path: "/patents/" }],
      body,
      extraJsonLd: [{ "@context": "https://schema.org", "@type": "CollectionPage", name: "Landmark elevator patents", url: `${BASE}/patents/` }],
    }),
    0.8,
  );
}

/* ══════════════════════════════════════════════════════════════════════════
   Decade pages
   ══════════════════════════════════════════════════════════════════════════ */

function buildDecadePage(d, index) {
  const route = decadePagePath(d);
  const win = decadeWindow(d);
  const rows = aggregates.years.filter((y) => y.year >= win.start && y.year <= win.end);
  const total = d.total;
  const avg = Math.round(total / rows.length);
  const topThemeEntry = topOf(Object.entries(d.themes), ([, count]) => count);
  const topTheme = themeByKey.get(topThemeEntry[0]);
  const topCompany = d.topCompanies[0];
  const peak = topOf(rows, (y) => y.total);
  const prev = aggregates.decades[index - 1];
  const next = aggregates.decades[index + 1];
  const landmarks = milestones.filter((m) => m.year >= win.start && m.year <= win.end);
  const partialNote = isPartialDecade(d)
    ? `Coverage note: because the open series covers grant years ${FIRST_YEAR}–${LAST_YEAR}, this page includes ${win.start}–${win.end} only.`
    : "";

  const title = `Elevator patents in the ${d.key}${isPartialDecade(d) ? ` (${win.start}–${win.end})` : ""} — Lift Atlas`;
  const description = `${fmt(total)} US elevator patents granted in the ${d.key} (${win.start}–${win.end}), ${fmt(avg)} a year. ${topTheme.label} was the top theme; ${topCompany.name} led assignees. Chart, tables and landmark plates.`;

  let comparison = "";
  if (prev) {
    const prevAvg = prev.total / (Math.min(prev.end, LAST_YEAR) - Math.max(prev.start, FIRST_YEAR) + 1);
    const change = Math.round((total / rows.length / prevAvg - 1) * 100);
    comparison += ` Average grants per year ${change >= 0 ? "rose" : "fell"} ${Math.abs(change)}% from the ${prev.key}.`;
  }

  const themeRows = themes
    .map(
      (theme) => `<tr>
            <th scope="row">${themePill(theme, { link: true })}</th>
            <td class="num">${fmt(d.themes[theme.key])}</td>
            <td class="num">${pct(d.themes[theme.key], total)}</td>
          </tr>`,
    )
    .join("\n");

  const leaderRows = d.topCompanies
    .slice(0, 8)
    .map(
      (c, i) => `<tr>
            <td class="rank">${String(i + 1).padStart(2, "0")}</td>
            <th scope="row">${companyMarkup(c.name)}</th>
            <td class="num">${fmt(c.count)}</td>
            <td class="num">${pct(c.count, total)}</td>
          </tr>`,
    )
    .join("\n");

  const chartLabel = `Stacked area chart of US elevator patents granted in the ${d.key}, ${win.start}–${win.end}, by primary theme. Peak year ${peak.year}: ${fmt(peak.total)} grants.`;

  const pager = `<nav class="pager" aria-label="Decade navigation">
        ${prev ? `<a class="prev" href="${decadePagePath(prev)}"><span class="readout-label">← Previous decade</span>${esc(decadeLabel(prev))}</a>` : "<span></span>"}
        ${next ? `<a class="next" href="${decadePagePath(next)}"><span class="readout-label">Next decade →</span>${esc(decadeLabel(next))}</a>` : "<span></span>"}
      </nav>`;

  const body = `<header class="page-hero">
        <div class="page-hero-copy">
          <p class="eyebrow">Decade <span class="dot">·</span> ${esc(decadeLabel(d))}</p>
          <h1>Elevator patents in the ${esc(d.key)}${isPartialDecade(d) ? ` (${win.start}–${win.end})` : ""}.</h1>
          <p class="page-lede">${fmt(total)} US elevator patents were granted in the ${esc(d.key)}${isPartialDecade(d) ? ` window ${win.start}–${win.end}` : ""} — an average of ${fmt(avg)} per year. ${esc(topTheme.label)} was the largest primary theme, and ${esc(topCompany.name)} was the most frequent assignee.</p>
          <div class="page-meta-row">
            <a class="btn btn-small btn-outline" href="/decades/">All decades</a>
            <a class="btn btn-small btn-outline" href="/?view=${encodeURIComponent(d.key)}#explore">Open this decade in the explorer</a>
          </div>
        </div>
      </header>
      <div class="stat-strip">
        ${statBlock("US grants", fmt(total), `${win.start}–${win.end}`)}
        ${statBlock("Average per year", fmt(avg), "granted patents")}
        ${statBlock("Largest theme", fmt(topThemeEntry[1]), `${topTheme.label} · ${pct(topThemeEntry[1], total)}`)}
        ${statBlock("Leading assignee", fmt(topCompany.count), `${topCompany.name} · ${pct(topCompany.count, total)}`)}
      </div>
      <section class="page-section">
        <div class="page-section-head">
          <h2>Grants year by year</h2>
          <span class="mono-tag">Peak: ${peak.year} · ${fmt(peak.total)} grants</span>
        </div>
        ${chartBlock({
          label: chartLabel,
          inner: stackedAreaMarkup({
            years: aggregates.years,
            themes,
            xStart: win.start,
            xEnd: win.end,
            width: 1000,
            height: 420,
            metric: "count",
            visible: themes.map((t) => t.key),
            highlight: "all",
            compact: false,
          }),
          captionLeft: "US granted patents · CPC B66B elevators · grant year · primary theme",
          captionRight: `${fmt(total)} grants · ${win.start}–${win.end}`,
        })}
        <p class="section-note">${esc(partialNote)} Stacked by primary CPC theme; theme totals add up to the decade total. ${esc(comparison.trim())} Source: USPTO PatentsView final release via Zenodo (data to 31 Dec 2024). <a href="/data/methodology.md">Read the methodology</a>.</p>
      </section>
      <section class="page-section">
        <div class="page-grid-2">
          <div>
            <div class="page-section-head"><h2>Theme mix</h2></div>
            <div class="table-wrap">
              <table class="page-table">
                <thead><tr><th scope="col">Primary theme</th><th class="num" scope="col">Patents</th><th class="num" scope="col">Share</th></tr></thead>
                <tbody>${themeRows}</tbody>
              </table>
            </div>
          </div>
          <div>
            <div class="page-section-head"><h2>Leading assignees</h2></div>
            <div class="table-wrap">
              <table class="page-table">
                <thead><tr><th class="rank">#</th><th scope="col">Assignee</th><th class="num" scope="col">Patents</th><th class="num" scope="col">Share</th></tr></thead>
                <tbody>${leaderRows}</tbody>
              </table>
            </div>
          </div>
        </div>
        <p class="section-note">Assignee counts overlap when patents have co-assignees; selected major brands are normalised across subsidiaries. Theme counts are mutually exclusive and sum to ${fmt(total)}.</p>
      </section>
      <section class="page-section">
        <div class="page-section-head">
          <h2>Landmark patents in this decade</h2>
          <a class="btn btn-small btn-outline" href="/patents/">All 18 plates</a>
        </div>
        ${landmarkCards(landmarks)}
        <p class="section-note">The ${milestones.length} landmark plates are a curated selection and are not part of the ${fmt(TOTAL)} statistical totals.</p>
      </section>
      ${footerCta({
        title: "Compare every year and theme.",
        text: "Switch the explorer to this decade, toggle themes, or export a poster of the current view.",
        primaryHref: `/?view=${encodeURIComponent(d.key)}#explore`,
        primaryLabel: `Explore the ${d.key}`,
        secondaryHref: "/?view=all#explore",
        secondaryLabel: "Open the full series",
      })}
      ${pager}`;

  writePage(
    route,
    pageHtml({
      route,
      title,
      description,
      active: "decades",
      crumbs: [
        { name: "Decades", path: "/decades/" },
        { name: decadeLabel(d), path: route },
      ],
      body,
      extraJsonLd: [
        {
          "@context": "https://schema.org",
          "@type": "Article",
          headline: `Elevator patents in the ${d.key}${isPartialDecade(d) ? ` (${win.start}–${win.end})` : ""}`,
          description,
          mainEntityOfPage: `${BASE}${route}`,
          author: { "@type": "Organization", name: "Lift Atlas" },
          publisher: { "@type": "Organization", name: "Lift Atlas" },
          dateModified: GENERATED_DATE,
        },
      ],
    }),
  );
}

/* ══════════════════════════════════════════════════════════════════════════
   Theme pages
   ══════════════════════════════════════════════════════════════════════════ */

function buildThemePage(theme) {
  const route = themePagePath(theme.key);
  const total = meta.totals.themes[theme.key];
  const share = pct(total, TOTAL);
  const yearCounts = aggregates.years.map((y) => ({ year: y.year, count: y.themes[theme.key] || 0 }));
  const peak = topOf(yearCounts, (r) => r.count);
  const bestDecade = topOf(aggregates.decades, (d) => d.themes[theme.key]);
  const topCompany = aggregates.themeCompanies[theme.key][0];
  const landmarks = milestones.filter((m) => m.theme === theme.key);
  const title = `${theme.label} elevator patents, 1976–2024 — Lift Atlas`;
  const description = `${fmt(total)} US elevator patents (${share} of all grants) in ${theme.label}, 1976–2024. Peak year ${peak.year}, top assignee ${topCompany.name}, decade trend and landmark patents.`;

  const decadeRows = aggregates.decades
    .map(
      (d) => `<tr>
            <th scope="row"><a href="${decadePagePath(d)}">${esc(decadeLabel(d))}</a></th>
            <td class="num">${fmt(d.themes[theme.key])}</td>
            <td class="num">${pct(d.themes[theme.key], total)}</td>
            <td class="num">${pct(d.themes[theme.key], d.total)}</td>
          </tr>`,
    )
    .join("\n");

  const companyRows = aggregates.themeCompanies[theme.key]
    .slice(0, 8)
    .map(
      (c, i) => `<tr>
            <td class="rank">${String(i + 1).padStart(2, "0")}</td>
            <th scope="row">${companyMarkup(c.name)}</th>
            <td class="num">${fmt(c.count)}</td>
            <td class="num">${pct(c.count, total)}</td>
          </tr>`,
    )
    .join("\n");

  const otherThemes = themes.filter((t) => t.key !== theme.key);
  const themeCards = otherThemes
    .map(
      (t) => `<a class="nav-card" href="${themePagePath(t.key)}">
          <div class="nav-card-top"><span>${esc(t.short)}</span><span>${pct(meta.totals.themes[t.key], TOTAL)}</span></div>
          <h3>${esc(t.label)}</h3>
          <p>${fmt(meta.totals.themes[t.key])} grants · peak year ${topOf(aggregates.years, (y) => y.themes[t.key]).year}</p>
          <div class="nav-card-foot"><span>Open theme</span><span class="nav-card-arrow">→</span></div>
        </a>`,
    )
    .join("\n");

  const chartLabel = `Stacked area chart of US elevator patents in ${theme.label}, ${FIRST_YEAR}–${LAST_YEAR}. Peak year ${peak.year}: ${fmt(peak.count)} grants.`;

  const body = `<header class="page-hero">
        <div class="page-hero-copy">
          <p class="eyebrow">Theme <span class="dot">·</span> 1976–2024</p>
          <h1>${esc(theme.label)} patents.</h1>
          <p class="page-lede">${esc(theme.description)} The theme accounts for ${fmt(total)} of the ${fmt(TOTAL)} US elevator patents granted between ${FIRST_YEAR} and ${LAST_YEAR} — ${share} of the series by primary CPC theme.</p>
          <div class="page-meta-row">
            <span class="theme-pill" style="--c:${theme.color}"><i></i>${esc(theme.label)}</span>
            <a class="btn btn-small btn-outline" href="/themes/">All themes</a>
            <a class="btn btn-small btn-outline" href="/?themes=${encodeURIComponent(theme.key)}#explore">Filter this theme in the explorer</a>
          </div>
        </div>
      </header>
      <div class="stat-strip">
        ${statBlock("Patents in the theme", fmt(total), `${FIRST_YEAR}–${LAST_YEAR}`)}
        ${statBlock("Share of all grants", share, `of ${fmt(TOTAL)} US elevator patents`)}
        ${statBlock("Peak year", String(peak.year), `${fmt(peak.count)} grants`)}
        ${statBlock("Largest decade", bestDecade.key, `${fmt(bestDecade.themes[theme.key])} grants`)}
      </div>
      <section class="page-section">
        <div class="page-section-head">
          <h2>${esc(theme.short)} patents over time</h2>
          <span class="mono-tag">Peak: ${peak.year} · ${fmt(peak.count)} grants</span>
        </div>
        ${chartBlock({
          label: chartLabel,
          inner: stackedAreaMarkup({
            years: aggregates.years,
            themes,
            xStart: FIRST_YEAR,
            xEnd: LAST_YEAR,
            width: 1000,
            height: 420,
            metric: "count",
            visible: [theme.key],
            highlight: theme.key,
            compact: false,
          }),
          captionLeft: "US granted patents · primary theme · grant year",
          captionRight: `${fmt(total)} grants · CPC groups ${theme.groups.join(", ")}`,
        })}
        <p class="section-note">Only this theme is plotted (counts, not share). Theme = first-listed elevator CPC subgroup; the other themes are hidden here because a patent is counted in one primary theme. Source: USPTO PatentsView final release via Zenodo. <a href="/data/methodology.md">Methodology</a>.</p>
      </section>
      <section class="page-section">
        <div class="page-grid-2">
          <div>
            <div class="page-section-head"><h2>By decade</h2></div>
            <div class="table-wrap">
              <table class="page-table">
                <thead><tr><th scope="col">Decade</th><th class="num" scope="col">Patents</th><th class="num" scope="col">Share of theme</th><th class="num" scope="col">Share of decade</th></tr></thead>
                <tbody>${decadeRows}</tbody>
              </table>
            </div>
            <p class="section-note">"Share of theme" is the decade's part of all ${fmt(total)} ${esc(theme.short)} grants; "share of decade" is the theme's part of that decade's total grants.</p>
          </div>
          <div>
            <div class="page-section-head"><h2>Top assignees in the theme</h2></div>
            <div class="table-wrap">
              <table class="page-table">
                <thead><tr><th class="rank">#</th><th scope="col">Assignee</th><th class="num" scope="col">Patents</th><th class="num" scope="col">Share</th></tr></thead>
                <tbody>${companyRows}</tbody>
              </table>
            </div>
            <p class="section-note">Counts include any named assignee, so co-assigned patents can count for more than one organisation. Selected major brands are normalised across subsidiaries.</p>
          </div>
        </div>
      </section>
      <section class="page-section">
        <div class="page-section-head">
          <h2>Landmark patents in this theme</h2>
          <a class="btn btn-small btn-outline" href="/patents/">All 18 plates</a>
        </div>
        ${landmarkCards(landmarks)}
      </section>
      ${footerCta({
        title: `Explore ${theme.short.toLowerCase()} patents year by year.`,
        text: "Isolate this theme in the interactive chart, compare its share of each year, or export a poster of the view.",
        primaryHref: `/?themes=${encodeURIComponent(theme.key)}#explore`,
        primaryLabel: "Open in explorer",
        secondaryHref: "/themes/",
        secondaryLabel: "All themes",
      })}
      <div class="related-block">
        <h2>Other themes</h2>
        <div class="card-grid">${themeCards}</div>
      </div>`;

  writePage(
    route,
    pageHtml({
      route,
      title,
      description,
      active: "themes",
      crumbs: [
        { name: "Themes", path: "/themes/" },
        { name: theme.label, path: route },
      ],
      body,
      extraJsonLd: [
        {
          "@context": "https://schema.org",
          "@type": "Article",
          headline: `${theme.label} patents, ${FIRST_YEAR}–${LAST_YEAR}`,
          description,
          mainEntityOfPage: `${BASE}${route}`,
          author: { "@type": "Organization", name: "Lift Atlas" },
          publisher: { "@type": "Organization", name: "Lift Atlas" },
          dateModified: GENERATED_DATE,
        },
      ],
    }),
  );
}

/* ══════════════════════════════════════════════════════════════════════════
   Company pages
   ══════════════════════════════════════════════════════════════════════════ */

function buildCompanyPage(profile, index, orderedProfiles) {
  const route = companyPagePath(profile);
  const { name, count, share, themes: themeCounts, years, peakYear, peakCount } = profile;
  const topThemeEntry = topOf(Object.entries(themeCounts), ([, n]) => n);
  const topTheme = themeByKey.get(topThemeEntry[0]);
  const landmarks = milestones.filter((m) => milestoneCompanyProfile(m)?.slug === profile.slug);
  const prev = orderedProfiles[index - 1];
  const next = orderedProfiles[index + 1];
  const title = `${name} elevator patents, 1976–2024 — Lift Atlas`;
  const description = `${fmt(count)} US elevator patents (${pct(count, TOTAL)} of all grants) name ${name} as assignee, 1976–2024. Top theme ${topTheme.label}, peak year ${peakYear}, decade trend and landmark plates.`;
  if (description.length > 158) {
    /* keep the snippet within typical SERP widths without losing the key numbers */
  }

  const decadeRows = aggregates.decades
    .map((d) => {
      const win = decadeWindow(d);
      const decadeCount = years.filter((y) => y.year >= win.start && y.year <= win.end).reduce((s, y) => s + y.count, 0);
      return `<tr>
            <th scope="row"><a href="${decadePagePath(d)}">${esc(decadeLabel(d))}</a></th>
            <td class="num">${fmt(decadeCount)}</td>
            <td class="num">${pct(decadeCount, count)}</td>
          </tr>`;
    })
    .join("\n");

  const themeRows = themes
    .map(
      (t) => `<tr>
            <th scope="row">${themePill(t, { link: true })}</th>
            <td class="num">${fmt(themeCounts[t.key])}</td>
            <td class="num">${pct(themeCounts[t.key], count)}</td>
          </tr>`,
    )
    .join("\n");

  const chartThemes = [{ key: "assigned", label: "Patents assigned", short: "Patents", color: "#171512", description: "", groups: [] }];
  const chartYears = years.map((row) => ({ year: row.year, total: row.count, themes: { assigned: row.count } }));
  const chartLabel = `Area chart of US elevator patents assigned to ${name} per grant year, ${FIRST_YEAR}–${LAST_YEAR}. Peak in ${peakYear}: ${powerLabel(peakCount)}.`;

  const branded = ["Otis", "Schindler", "KONE", "TK Elevator", "Mitsubishi Electric", "Toshiba", "Hitachi", "Fujitec", "Hyundai Elevator"].includes(name);
  const mappingNote = {
    Otis: "Includes patents assigned to Otis Elevator Company entities.",
    Schindler: "Includes patents assigned to Schindler entities and Inventio AG, the Schindler group's research company.",
    "TK Elevator": "Includes patents assigned to thyssenkrupp and TK Elevator entities.",
    "Mitsubishi Electric": "Includes patents assigned to Mitsubishi Electric entities and research laboratories.",
    Toshiba: "Includes patents assigned to Toshiba and Toshiba Elevator entities.",
  }[name];

  const pager = `<nav class="pager" aria-label="Company navigation">
        ${prev ? `<a class="prev" href="${companyPagePath(prev)}"><span class="readout-label">← Previous company</span>${esc(prev.name)}</a>` : "<span></span>"}
        ${next ? `<a class="next" href="${companyPagePath(next)}"><span class="readout-label">Next company →</span>${esc(next.name)}</a>` : "<span></span>"}
      </nav>`;

  const body = `<header class="page-hero">
        <div class="page-hero-copy">
          <p class="eyebrow">Assignee profile <span class="dot">·</span> 1976–2024</p>
          <h1>Elevator patents assigned to ${esc(name)}.</h1>
          <p class="page-lede"><strong>${esc(name)}</strong> is named as an assignee on ${fmt(count)} of the ${fmt(TOTAL)} US elevator patents granted between ${FIRST_YEAR} and ${LAST_YEAR} — ${pct(count, TOTAL)} of the series. Its largest primary theme is ${esc(topTheme.label)} (${fmt(topThemeEntry[1])} patents); its strongest grant year was ${peakYear}, with ${fmt(peakCount)} patents.</p>
          <div class="page-meta-row">
            <a class="btn btn-small btn-outline" href="/companies/">All companies</a>
            <a class="btn btn-small btn-outline" href="/?view=all#explore">Open the explorer</a>
          </div>
        </div>
      </header>
      <div class="stat-strip">
        ${statBlock("Patents assigned", fmt(count), "1976–2024 US grants")}
        ${statBlock("Share of the series", pct(count, TOTAL), `of ${fmt(TOTAL)} patents`)}
        ${statBlock("Peak grant year", String(peakYear ?? "—"), peakYear ? `${fmt(peakCount)} patents that year` : "")}
        ${statBlock("Largest theme", fmt(topThemeEntry[1]), `${topTheme.label} · ${pct(topThemeEntry[1], count)}`)}
      </div>
      <section class="page-section">
        <div class="page-section-head">
          <h2>${esc(name)} patents over time</h2>
          <span class="mono-tag">Peak: ${peakYear} · ${fmt(peakCount)}</span>
        </div>
        ${chartBlock({
          label: chartLabel,
          inner: stackedAreaMarkup({
            years: chartYears,
            themes: chartThemes,
            xStart: FIRST_YEAR,
            xEnd: LAST_YEAR,
            width: 1000,
            height: 420,
            metric: "count",
            visible: ["assigned"],
            highlight: "all",
            compact: false,
          }),
          captionLeft: "US granted patents · assignee normalised · grant year",
          captionRight: `${fmt(count)} patents · ${FIRST_YEAR}–${LAST_YEAR}`,
        })}
        <p class="section-note">Counts include every patent where this organisation appears as any assignee, so co-assigned patents can count for more than one organisation. ${esc(mappingNote || (branded ? "Subsidiaries are mapped to the brand." : "The organisation appears exactly as named in the PatentsView disambiguated assignee table."))} Source: USPTO PatentsView final release via Zenodo. <a href="/data/methodology.md">Methodology</a>.</p>
      </section>
      <section class="page-section">
        <div class="page-grid-2">
          <div>
            <div class="page-section-head"><h2>Theme mix</h2></div>
            <div class="table-wrap">
              <table class="page-table">
                <thead><tr><th scope="col">Primary theme</th><th class="num" scope="col">Patents</th><th class="num" scope="col">Share</th></tr></thead>
                <tbody>${themeRows}</tbody>
              </table>
            </div>
            <p class="section-note">Shares are of ${esc(name)}'s ${fmt(count)} assigned grants. Theme totals add to ${fmt(count)}.</p>
          </div>
          <div>
            <div class="page-section-head"><h2>By decade</h2></div>
            <div class="table-wrap">
              <table class="page-table">
                <thead><tr><th scope="col">Decade</th><th class="num" scope="col">Patents</th><th class="num" scope="col">Share</th></tr></thead>
                <tbody>${decadeRows}</tbody>
              </table>
            </div>
            <p class="section-note">By grant year. The 1970s cover 1976–1979 and the 2020s cover 2020–2024 in the snapshot.</p>
          </div>
        </div>
      </section>
      <section class="page-section">
        <div class="page-section-head">
          <h2>Landmark patents linked to ${esc(name)}</h2>
          <a class="btn btn-small btn-outline" href="/patents/">All 18 plates</a>
        </div>
        ${landmarkCards(landmarks)}
        ${landmarks.length ? `<p class="section-note">Curated landmark plates are separate from the statistical totals on this page.</p>` : ""}
      </section>
      ${footerCta({
        title: "Put the numbers in context.",
        text: "See this organisation's themes and decades against the full US elevator patent record, or browse the other assignee profiles.",
        primaryHref: "/companies/",
        primaryLabel: "All company profiles",
        secondaryHref: "/?view=all#explore",
        secondaryLabel: "Open the explorer",
      })}
      ${pager}`;

  writePage(
    route,
    pageHtml({
      route,
      title,
      description,
      active: "companies",
      crumbs: [
        { name: "Companies", path: "/companies/" },
        { name, path: route },
      ],
      body,
      extraJsonLd: [
        {
          "@context": "https://schema.org",
          "@type": "ProfilePage",
          name: `${name} elevator patents`,
          description,
          mainEntity: { "@type": "Organization", name },
          dateModified: GENERATED_DATE,
        },
      ],
    }),
  );
}

function powerLabel(n) {
  return `${fmt(n)} patents`;
}

/* ══════════════════════════════════════════════════════════════════════════
   Patent (landmark) pages
   ══════════════════════════════════════════════════════════════════════════ */

function buildPatentPage(m, index) {
  const route = patentPath(m);
  const theme = themeByKey.get(m.theme);
  const decade = decadeForYear(m.year);
  const company = milestoneCompanyProfile(m);
  const prev = milestones[index - 1];
  const next = milestones[index + 1];
  const title = `${m.number}: ${clip(m.title, 60)} — Lift Atlas`;
  const description = clip(
    `${m.number} (${fmtDate(m.date)}): ${m.story} Filed as a curated landmark by ${m.inventor} in the Lift Atlas.`,
    158,
  );

  const yearLinks = [
    theme
      ? `<a class="btn btn-small btn-outline" href="${themePagePath(theme.key)}">Explore the ${esc(theme.label.toLowerCase())} theme</a>`
      : "",
    decade
      ? `<a class="btn btn-small btn-outline" href="${decadePagePath(decade)}">Open the ${esc(decade.key)}</a>`
      : `<a class="btn btn-small btn-outline" href="/patents/">All landmark patents</a>`,
    company ? `<a class="btn btn-small btn-outline" href="${companyPagePath(company)}">${esc(company.name)} profile</a>` : "",
  ]
    .filter(Boolean)
    .join("");

  const pager = `<nav class="pager" aria-label="Landmark patent navigation">
        ${prev ? `<a class="prev" href="${patentPath(prev)}"><span class="readout-label">← Previous plate</span>${esc(prev.title)}</a>` : "<span></span>"}
        ${next ? `<a class="next" href="${patentPath(next)}"><span class="readout-label">Next plate →</span>${esc(next.title)}</a>` : "<span></span>"}
      </nav>`;

  const relatedCards = [
    theme
      ? `<a class="nav-card" href="${themePagePath(theme.key)}"><div class="nav-card-top"><span>Theme</span><span>${pct(meta.totals.themes[theme.key], TOTAL)}</span></div><h3>${esc(theme.label)}</h3><p>${fmt(meta.totals.themes[theme.key])} patents in this theme since 1976.</p><div class="nav-card-foot"><span>Open theme</span><span class="nav-card-arrow">→</span></div></a>`
      : "",
    decade
      ? `<a class="nav-card" href="${decadePagePath(decade)}"><div class="nav-card-top"><span>Decade</span><span>${decade.total ? fmt(decade.total) : ""}</span></div><h3>Elevator patents in the ${esc(decade.key)}</h3><p>${fmt(decade.total)} US grants, ${pct(decade.total, TOTAL)} of the series.</p><div class="nav-card-foot"><span>Open decade</span><span class="nav-card-arrow">→</span></div></a>`
      : `<a class="nav-card" href="/decades/"><div class="nav-card-top"><span>Decade</span><span>Before 1976</span></div><h3>Browse by decade</h3><p>This landmark predates the 1976–2024 statistical series.</p><div class="nav-card-foot"><span>Open decades</span><span class="nav-card-arrow">→</span></div></a>`,
    `<a class="nav-card" href="/patents/"><div class="nav-card-top"><span>Collection</span><span>18 plates</span></div><h3>All landmark patents</h3><p>From Otis's 1861 safety brake to 2023 software-defined lifts.</p><div class="nav-card-foot"><span>Open collection</span><span class="nav-card-arrow">→</span></div></a>`,
  ]
    .filter(Boolean)
    .join("\n");

  const sourceLinks = [
    `<a href="${esc(m.sourceUrl)}" target="_blank" rel="noopener">Open patent record on Google Patents ↗</a>`,
    ...(m.extraSources || []).map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label)} ↗</a>`),
  ].join("");

  const assigneeLabel = m.assignee && m.assignee !== "—" ? m.assignee : "None recorded";
  const body = `<div class="patent-layout">
        <figure class="patent-figure">
          <div class="patent-figure-frame">
            <a href="/${esc(m.drawing)}" aria-label="Open full-size drawing of ${esc(m.number)}">
              <img src="/${esc(m.drawing)}" width="${m.drawingWidth || 1400}" height="${m.drawingHeight || 2000}" alt="${esc(m.drawingAlt)}" fetchpriority="high" />
            </a>
          </div>
          <figcaption><span>Drawing sheet · ${esc(m.number)} · ${fmtDate(m.date)}</span><span>Public-record patent image via Google Patents</span></figcaption>
        </figure>
        <div class="patent-copy">
          <div class="page-hero-copy">
            <p class="eyebrow">Landmark patent <span class="dot">·</span> Plate ${String(index + 1).padStart(2, "0")} / ${milestones.length}</p>
            <h1 style="font-family:var(--serif);font-weight:600;font-size:clamp(36px,4.4vw,58px);line-height:1.01;letter-spacing:-0.025em;margin-top:12px">${esc(m.title)}</h1>
            <div class="page-meta-row">
              <span class="theme-pill" style="--c:${theme.color}"><i></i>${esc(theme.label)}</span>
              <span class="meta-strong">${esc(m.number)} · granted ${esc(fmtDate(m.date))}</span>
            </div>
            <p class="page-lede" style="font-size:16.5px;line-height:1.65">${esc(m.story)}</p>
          </div>
          <div class="why-box">
            <span class="readout-label">Why it matters</span>
            <blockquote>${esc(m.why)}</blockquote>
          </div>
          <dl class="detail-grid">
            <div><dt class="readout-label">Patent number</dt><dd>${esc(m.number)}</dd></div>
            <div><dt class="readout-label">Granted</dt><dd><time datetime="${esc(m.date)}">${esc(fmtDate(m.date))}</time></dd></div>
            <div><dt class="readout-label">Inventor(s)</dt><dd>${esc(m.inventor)}</dd></div>
            <div><dt class="readout-label">Assignee / applicant</dt><dd>${esc(assigneeLabel)}${company ? ` <a href="${companyPagePath(company)}">(profile)</a>` : ""}</dd></div>
            <div><dt class="readout-label">Theme</dt><dd>${themePill(theme, { link: true })}</dd></div>
            <div><dt class="readout-label">Era</dt><dd>${m.year < FIRST_YEAR ? "Curated landmark · before the data series (not counted in totals)" : "Curated landmark · data era (not counted in totals)"}</dd></div>
          </dl>
          <div class="source-links">${sourceLinks}</div>
          <p class="section-note" style="margin-top:16px">Drawing: patent sheet from ${esc(m.number)} via Google Patents. Curated text summarises the patent record and cited sources. The 18 landmark plates are not included in the ${fmt(TOTAL)} statistical grants.</p>
          <div class="page-meta-row" style="margin-top:22px">${yearLinks}</div>
        </div>
      </div>
      <nav class="related-block" aria-label="Related pages" style="border-top:1px solid var(--rule);padding-top:32px">
        <h2>Keep exploring</h2>
        <div class="card-grid">${relatedCards}</div>
      </nav>
      ${pager}`;

  writePage(
    route,
    pageHtml({
      route,
      title,
      description,
      active: "patents",
      crumbs: [
        { name: "Patents", path: "/patents/" },
        { name: m.number, path: route },
      ],
      body,
      extraJsonLd: [
        {
          "@context": "https://schema.org",
          "@type": "Article",
          headline: m.title,
          description: clip(m.story, 240),
          datePublished: m.date,
          mainEntityOfPage: `${BASE}${route}`,
          author: { "@type": "Organization", name: "Lift Atlas" },
          publisher: { "@type": "Organization", name: "Lift Atlas" },
          about: { "@type": "Thing", name: m.title },
          isBasedOn: m.sourceUrl,
          dateModified: GENERATED_DATE,
        },
      ],
    }),
  );
}

function fmtDate(iso) {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${iso}T00:00:00Z`),
  );
}

/* ══════════════════════════════════════════════════════════════════════════
   Build everything
   ══════════════════════════════════════════════════════════════════════════ */

for (const dir of ["decades", "themes", "companies", "patents"]) {
  rmSync(join(pub, dir), { recursive: true, force: true });
}

buildDecadesHub();
aggregates.decades.forEach((d, i) => buildDecadePage(d, i));
buildThemeHub();
themes.forEach((t) => buildThemePage(t));
buildCompaniesHub();
const orderedProfiles = Object.values(profiles).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
orderedProfiles.forEach((p, i) => buildCompanyPage(p, i, orderedProfiles));
buildPatentsHub();
milestones.forEach((m, i) => buildPatentPage(m, i));

// Sitemap: homepage + every generated page, stable ordering.
const homeEntry = { loc: `${BASE}/`, priority: 1.0 };
const entries = [homeEntry, ...sitemapEntries];
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries
  .map(
    (e) => `  <url>
    <loc>${esc(e.loc)}</loc>
    <lastmod>${GENERATED_DATE}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>${e.priority.toFixed(1)}</priority>
  </url>`,
  )
  .join("\n")}
</urlset>
`;
writeFileSync(join(pub, "sitemap.xml"), xml);

console.log(`✓ built ${entries.length} sitemap URLs (${entries.length - 1} static browse pages + home)`);
console.log(`  /decades/: ${aggregates.decades.length} pages; /themes/: ${themes.length} pages; /companies/: ${orderedProfiles.length} profiles; /patents/: ${milestones.length} pages`);
