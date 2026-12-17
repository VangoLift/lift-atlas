import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const pub = join(root, "public");
const BASE = "https://atlas.vangolift.com";
const meta = JSON.parse(readFileSync(join(pub, "data", "meta.json"), "utf8"));
const aggregates = JSON.parse(readFileSync(join(pub, "data", "aggregates.json"), "utf8"));
const milestones = JSON.parse(readFileSync(join(pub, "data", "milestones.json"), "utf8"));
const profiles = aggregates.companies.profiles;
const orderedProfiles = Object.values(profiles).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

const patentSlug = (m) => m.number.toLowerCase().replaceAll(",", "").replace(/\s+/g, "-");
const expectedRoutes = [
  "/",
  "/decades/",
  ...aggregates.decades.map((d) => `/decades/${d.key}/`),
  "/themes/",
  ...meta.themes.map((t) => `/themes/${t.key}/`),
  "/companies/",
  ...orderedProfiles.map((p) => `/companies/${p.slug}/`),
  "/patents/",
  ...milestones.map((m) => `/patents/${patentSlug(m)}/`),
];

function decodeEntities(text) {
  return text
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'");
}

function routeToFile(route) {
  if (route === "/") return join(pub, "index.html");
  if (!route.startsWith("/")) return null;
  const clean = route.replace(/^\/+/, "");
  if (route.endsWith("/")) return join(pub, clean, "index.html");
  if (existsSync(join(pub, clean))) return join(pub, clean);
  if (existsSync(join(pub, clean, "index.html"))) return join(pub, clean, "index.html");
  return null;
}

function resolveInternalLink(href) {
  if (!href || href.startsWith("#") || href.startsWith("http://") || href.startsWith("https://") || href.startsWith("mailto:") || href.startsWith("data:")) return null;
  const cleanPath = href.split("#")[0].split("?")[0];
  if (!cleanPath) return null;
  if (cleanPath.startsWith("/")) return cleanPath;
  // Relative links on root-level generated pages behave like absolute paths.
  return "/" + cleanPath.replace(/^\.\//, "");
}

const pageHtmlByRoute = new Map();
for (const route of expectedRoutes) {
  if (route === "/") continue;
  const file = routeToFile(route);
  assert.ok(file && existsSync(file), `expected generated page for ${route}`);
  pageHtmlByRoute.set(route, readFileSync(file, "utf8"));
}

test("expected browse pages and sitemap are generated", () => {
  assert.equal(expectedRoutes.length, 42);
  assert.equal(pageHtmlByRoute.size, 41);
  assert.equal(aggregates.decades.length, 6);
  assert.equal(meta.themes.length, 5);
  assert.equal(orderedProfiles.length, 8);
  assert.equal(milestones.length, 18);
  for (const route of expectedRoutes) {
    if (route === "/") continue;
    const html = pageHtmlByRoute.get(route);
    assert.match(html, /^<!doctype html>/i, `${route} doctype`);
    assert.match(html, /<html lang="en">/, `${route} lang`);
    assert.match(html, /<meta name="robots" content="index, follow" \/>/, `${route} robots index`);
    assert.ok(!/\/js\/app\.js/.test(html), `${route} must not depend on app.js`);
  }
  const sitemap = readFileSync(join(pub, "sitemap.xml"), "utf8");
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs, expectedRoutes.map((r) => `${BASE}${r}`));
  assert.equal(new Set(locs).size, locs.length);
  assert.match(sitemap, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  const robots = readFileSync(join(pub, "robots.txt"), "utf8");
  assert.match(robots, /Sitemap: https:\/\/atlas\.vangolift\.com\/sitemap\.xml/);
});

test("every browse page has unique SEO metadata, one H1, canonical, OG and JSON-LD", () => {
  const titles = new Map();
  const descriptions = new Map();
  for (const [route, html] of pageHtmlByRoute) {
    const title = decodeEntities(html.match(/<title>([^<]+)<\/title>/)?.[1] || "");
    const description = decodeEntities(html.match(/<meta name="description" content="([^"]*)"/)?.[1] || "");
    const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
    const ogUrl = html.match(/<meta property="og:url" content="([^"]+)"/)?.[1];
    const ogImage = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1];
    assert.ok(title.length >= 25 && title.length <= 95, `${route} title length ${title.length}: ${title}`);
    assert.ok(description.length >= 60 && description.length <= 175, `${route} description length ${description.length}: ${description}`);
    assert.equal(canonical, `${BASE}${route}`, `${route} canonical`);
    assert.equal(ogUrl, canonical, `${route} og:url`);
    assert.equal(ogImage, `${BASE}/og/cover.png`, `${route} og:image`);
    assert.equal(titles.has(title), false, `duplicate title ${title} (${route} vs ${titles.get(title)})`);
    assert.equal(descriptions.has(description), false, `duplicate description on ${route} vs ${descriptions.get(description)}`);
    titles.set(title, route);
    descriptions.set(description, route);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, `${route} must have exactly one h1`);
    assert.ok(!/\bundefined\b|\bNaN\b|\[object Object\]|\{\{/.test(html), `${route} contains template leakage`);
    const ldBlocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    assert.ok(ldBlocks.length >= 2, `${route} needs BreadcrumbList + WebPage JSON-LD`);
    assert.ok(ldBlocks.some((b) => b["@type"] === "BreadcrumbList"), `${route} breadcrumb JSON-LD`);
    assert.ok(ldBlocks.some((b) => b["@type"] === "WebPage"), `${route} WebPage JSON-LD`);
  }
});

test("all internal links and asset references in generated pages resolve to local files", () => {
  for (const [route, html] of pageHtmlByRoute) {
    const links = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
    for (const raw of new Set(links)) {
      if (raw.startsWith("https://") || raw.startsWith("http://") || raw.startsWith("mailto:") || raw.startsWith("data:") || raw.startsWith("#")) continue;
      const path = resolveInternalLink(raw);
      assert.ok(path, `unresolvable relative reference ${raw} on ${route}`);
      assert.ok(routeToFile(path), `broken internal link ${raw} on ${route} -> ${path}`);
    }
  }
  // The main Atlas footer must expose all four browse hubs to crawlers/users.
  const home = readFileSync(join(pub, "index.html"), "utf8");
  for (const hub of ["/decades/", "/themes/", "/companies/", "/patents/"]) {
    assert.ok(home.includes(`href="${hub}"`), `home page must link to ${hub}`);
  }
  assert.ok(existsSync(join(pub, "pages.css")));
});

test("decade pages match the computed snapshot and cross-link themes, assignees and patents", () => {
  const d1990s = aggregates.decades.find((d) => d.key === "1990s");
  const html = pageHtmlByRoute.get("/decades/1990s/");
  assert.match(html, /<h1>Elevator patents in the 1990s\.<\/h1>/);
  assert.ok(html.includes("1,221") && html.includes("122") && html.includes("418") && html.includes("419"));
  assert.ok(html.includes("1990–1999"));
  assert.ok(html.includes('href="/themes/control/"'));
  assert.ok(html.includes('href="/companies/otis/"'));
  assert.ok(html.includes('href="/patents/us-4991694/"'));
  assert.ok(html.includes('class="page-chart"'));
  assert.ok(html.includes('href="/?view=1990s#explore"'));
  assert.equal(d1990s.total, 1221);

  const partial1970s = pageHtmlByRoute.get("/decades/1970s/");
  assert.ok(partial1970s.includes("1976–1979"));
  assert.ok(partial1970s.includes("Coverage note"));
  const partial2020s = pageHtmlByRoute.get("/decades/2020s/");
  assert.ok(partial2020s.includes("2020–2024"));
  assert.ok(partial2020s.includes("1,748"));
  for (const d of aggregates.decades) {
    const page = pageHtmlByRoute.get(`/decades/${d.key}/`);
    assert.ok(page.includes(String(new Intl.NumberFormat("en-US").format(d.total))), `${d.key} total missing`);
  }
  // Hub links to all six decades.
  const hub = pageHtmlByRoute.get("/decades/");
  for (const d of aggregates.decades) assert.ok(hub.includes(`href="/decades/${d.key}/"`));
});

test("theme, company and patent pages carry computed figures and valid relationships", () => {
  const control = pageHtmlByRoute.get("/themes/control/");
  assert.match(control, /<h1>Control &amp; signalling patents\.<\/h1>/);
  assert.ok(control.includes("2,512") && control.includes("33.3%") && control.includes("2019"));
  assert.ok(control.includes('href="/?themes=control#explore"'));
  assert.equal((control.match(/class="area area-/g) || []).length, 1, "theme chart plots only that theme");
  assert.ok(control.includes('href="/decades/1990s/"'));
  for (const theme of meta.themes) {
    const page = pageHtmlByRoute.get(`/themes/${theme.key}/`);
    const total = new Intl.NumberFormat("en-US").format(meta.totals.themes[theme.key]);
    assert.ok(page.includes(total), `${theme.key} total missing`);
    assert.ok(page.includes(`href="/?themes=${theme.key}#explore"`));
  }

  const otis = pageHtmlByRoute.get("/companies/otis/");
  assert.ok(otis.includes("1,978") && otis.includes("26.2%") && otis.includes("2022"));
  assert.ok(otis.includes('href="/companies/schindler/"'));
  assert.ok(otis.includes('href="/themes/control/"'));
  assert.ok(otis.includes('href="/decades/2020s/"'));
  assert.ok(otis.includes('href="/patents/us-5024295/"'));
  const west = pageHtmlByRoute.get("/companies/westinghouse-electric/");
  assert.ok(west.includes("Westinghouse Electric Company LLC") && west.includes("177"));
  assert.ok(west.includes('href="/decades/1970s/"'));
  const companyHub = pageHtmlByRoute.get("/companies/");
  for (const p of orderedProfiles) assert.ok(companyHub.includes(`href="/companies/${p.slug}/"`));

  const otisPatent = pageHtmlByRoute.get("/patents/us-31128/");
  assert.ok(otisPatent.includes("Improvement in hoisting apparatus"));
  assert.ok(otisPatent.includes("Elisha G. Otis"));
  assert.ok(otisPatent.includes("None recorded"));
  assert.ok(otisPatent.includes("https://patents.google.com/patent/US31128A/en"));
  assert.ok(otisPatent.includes('href="/themes/safety/"'));
  assert.ok(otisPatent.includes('src="/assets/patents/otis-1861.webp"'));
  assert.ok(otisPatent.includes("Why it matters"));
  assert.ok(otisPatent.indexOf("Why it matters") < otisPatent.indexOf("<blockquote>"));

  const modern = pageHtmlByRoute.get("/patents/us-4991694/");
  assert.ok(modern.includes("Inventio AG (Schindler group)"));
  assert.ok(modern.includes('href="/companies/schindler/"'));
  assert.ok(modern.includes('href="/decades/1990s/"'));
  assert.ok(modern.includes("not counted in totals"));

  const patentHub = pageHtmlByRoute.get("/patents/");
  for (const m of milestones) assert.ok(patentHub.includes(`href="/patents/${patentSlug(m)}/"`));
  assert.equal((patentHub.match(/class="plate-card"/g) || []).length, 18);
});

test("generated pages are internally consistent for every company profile", () => {
  for (const p of orderedProfiles) {
    const html = pageHtmlByRoute.get(`/companies/${p.slug}/`);
    assert.ok(html.includes(new Intl.NumberFormat("en-US").format(p.count)), `${p.name} count`);
    assert.ok(html.includes(p.name), `${p.name} display name`);
    const slugLinks = [...html.matchAll(/href="\/companies\/([^/"]+)\/"/g)].map((m) => m[1]);
    for (const s of slugLinks) {
      assert.ok(orderedProfiles.some((x) => x.slug === s) || s === "", `unknown company link ${s} on ${p.slug}`);
    }
    const years = p.years.reduce((s, y) => s + y.count, 0);
    assert.equal(years, p.count, `profile years must sum to count for ${p.name}`);
    assert.equal(Object.values(p.themes).reduce((a, b) => a + b, 0), p.count, `theme mix must sum to count for ${p.name}`);
  }
});
