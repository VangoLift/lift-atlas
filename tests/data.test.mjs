import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const pub = join(root, "public");
const meta = JSON.parse(readFileSync(join(pub, "data", "meta.json"), "utf8"));
const aggregates = JSON.parse(readFileSync(join(pub, "data", "aggregates.json"), "utf8"));
const milestones = JSON.parse(readFileSync(join(pub, "data", "milestones.json"), "utf8"));
const csv = readFileSync(join(pub, "data", "lift-patents-annual.csv"), "utf8").trim().split("\n");
const themeKeys = meta.themes.map((t) => t.key);

test("dataset metadata is complete and pinned to a public snapshot", () => {
  assert.equal(meta.schemaVersion, 1);
  assert.equal(meta.dataset.snapshot, "2024-12-31");
  assert.equal(meta.dataset.sourceDoi, "10.5281/zenodo.15783125");
  assert.match(meta.dataset.sourceUrl, /^https:\/\/zenodo\.org\/records\/15783125$/);
  assert.ok(meta.dataset.knownLimits.length >= 4);
  assert.deepEqual(themeKeys, ["control", "safety", "doors", "drive", "types"]);
});

test("annual series is contiguous and internally consistent", () => {
  const years = aggregates.years;
  assert.equal(years.length, 49);
  assert.equal(years[0].year, 1976);
  assert.equal(years[years.length - 1].year, 2024);
  for (let i = 1; i < years.length; i += 1) assert.equal(years[i].year, years[i - 1].year + 1);

  let running = 0;
  for (const row of years) {
    const sum = themeKeys.reduce((s, k) => s + row.themes[k], 0);
    assert.equal(sum, row.total, `theme sum mismatch in ${row.year}`);
    for (const key of themeKeys) assert.ok(row.themes[key] >= 0);
    running += row.total;
  }
  assert.equal(running, meta.totals.patents);
  assert.equal(meta.totals.patents, 7548);
  assert.equal(meta.totals.firstYear, 1976);
  assert.equal(meta.totals.lastYear, 2024);

  const themeSums = Object.fromEntries(themeKeys.map((k) => [k, years.reduce((s, y) => s + y.themes[k], 0)]));
  assert.deepEqual(themeSums, meta.totals.themes);
  assert.equal(Object.values(themeSums).reduce((a, b) => a + b, 0), meta.totals.patents);
});

test("decade aggregates add up to the annual series", () => {
  assert.equal(aggregates.decades.length, 6);
  let decadeTotal = 0;
  for (const d of aggregates.decades) {
    const inDecade = aggregates.years.filter((y) => y.year >= d.start && y.year <= d.end);
    assert.ok(inDecade.length > 0, `decade ${d.key} has no years`);
    const computedTotal = inDecade.reduce((s, y) => s + y.total, 0);
    assert.equal(d.total, computedTotal, `decade total mismatch for ${d.key}`);
    decadeTotal += d.total;
    for (const key of themeKeys) {
      const computed = inDecade.reduce((s, y) => s + y.themes[key], 0);
      assert.equal(d.themes[key], computed, `decade theme mismatch ${d.key}/${key}`);
    }
    assert.ok(d.topCompanies.length > 0);
    for (let i = 1; i < d.topCompanies.length; i += 1) {
      assert.ok(d.topCompanies[i - 1].count >= d.topCompanies[i].count, "topCompanies not sorted");
    }
    assert.equal(aggregates.companies.byDecade[d.key][0].name, d.topCompanies[0].name);
  }
  assert.equal(decadeTotal, meta.totals.patents);
  assert.equal(aggregates.companies.overall.length, meta.totals.organizations);
  assert.equal(aggregates.countries.length, meta.totals.countriesSeen);
  assert.equal(aggregates.companies.overall[0].name, "Otis");
  for (let i = 1; i < aggregates.companies.overall.length; i += 1) {
    assert.ok(aggregates.companies.overall[i - 1].count >= aggregates.companies.overall[i].count);
  }
});

test("key decade numbers quoted in the story match the data", () => {
  const byKey = Object.fromEntries(aggregates.decades.map((d) => [d.key, d]));
  const avg = (key) => {
    const d = byKey[key];
    const ys = aggregates.years.filter((y) => y.year >= d.start && y.year <= d.end);
    return Math.round(ys.reduce((s, y) => s + y.total, 0) / ys.length);
  };
  assert.equal(byKey["1970s"].total, 246);
  assert.equal(byKey["1970s"].topCompanies[0].name, "Westinghouse Electric Company LLC");
  assert.equal(byKey["1970s"].topCompanies[0].count, 59);
  assert.equal(byKey["1980s"].total, 766);
  assert.equal(byKey["1980s"].topCompanies[0].name, "Mitsubishi Electric");
  assert.equal(byKey["1980s"].topCompanies[0].count, 183);
  assert.equal(byKey["1990s"].total, 1221);
  assert.equal(byKey["1990s"].topCompanies[0].name, "Otis");
  assert.equal(byKey["1990s"].topCompanies[0].count, 419);
  assert.equal(byKey["1990s"].themes.control, 418);
  assert.equal(byKey["2010s"].total, 2335);
  assert.equal(byKey["2010s"].themes.safety, 493);
  assert.equal(byKey["2000s"].themes.safety, 207);
  assert.equal(byKey["2010s"].topCompanies[0].count, 533);
  assert.equal(byKey["2020s"].total, 1748);
  assert.equal(byKey["2020s"].topCompanies[0].count, 694);
  assert.equal(avg("1980s"), 77);
  assert.equal(avg("1990s"), 122);
  assert.equal(avg("2010s"), 234);
  assert.equal(avg("2020s"), 350);
  assert.equal(byKey["2010s"].total, 2335);
  const peak = aggregates.years.reduce((a, b) => (b.total > a.total ? b : a));
  assert.equal(peak.year, 2019);
  assert.equal(peak.total, 389);
});

test("CSV export mirrors the annual JSON series", () => {
  assert.equal(csv[0], ["year", "total", ...themeKeys].join(","));
  assert.equal(csv.length - 1, aggregates.years.length);
  aggregates.years.forEach((row, i) => {
    const expected = [row.year, row.total, ...themeKeys.map((k) => row.themes[k])].join(",");
    assert.equal(csv[i + 1], expected);
  });
});

test("curated landmark set is complete, sorted and has local drawings", () => {
  assert.equal(milestones.length, 18);
  assert.equal(meta.totals.landmarks, milestones.length);
  assert.equal(new Set(milestones.map((m) => m.id)).size, milestones.length);
  assert.equal(new Set(milestones.map((m) => m.patentId)).size, milestones.length);
  for (let i = 1; i < milestones.length; i += 1) {
    assert.ok(milestones[i - 1].date <= milestones[i].date, "milestones must be chronological");
  }
  assert.equal(milestones[0].year, 1861);
  const early = milestones.filter((m) => m.year < 1976);
  const modern = milestones.filter((m) => m.year >= 1976);
  assert.equal(early.length, 7);
  assert.equal(modern.length, 11);
  for (const m of milestones) {
    assert.ok(themeKeys.includes(m.theme), `invalid theme in ${m.id}`);
    assert.match(m.sourceUrl, /^https:\/\/patents\.google\.com\/patent\//);
    assert.ok(m.story.length > 40 && m.why.length > 20, `sparse copy in ${m.id}`);
    assert.ok(m.title && m.inventor && m.number && m.date);
    assert.ok(m.drawing && m.drawing.startsWith("assets/patents/"), `missing drawing ref in ${m.id}`);
    const drawingPath = join(pub, m.drawing);
    assert.ok(existsSync(drawingPath), `drawing file missing: ${m.drawing}`);
    assert.ok(statSync(drawingPath).size > 2500, `drawing too small: ${m.drawing}`);
  }
  // A few well-known facts that should not drift.
  const otis = milestones.find((m) => m.id === "otis-1861");
  assert.equal(otis.patentId, "US31128A");
  assert.equal(otis.date, "1861-01-15");
  const miles = milestones.find((m) => m.id === "miles-1887");
  assert.equal(miles.inventor, "Alexander Miles");
  const last = milestones[milestones.length - 1];
  assert.equal(last.year, 2023);
});

test("colour tokens keep small text at 4.5:1 contrast or better", () => {
  const css = readFileSync(join(pub, "styles.css"), "utf8");
  const token = (name) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
  const lum = (hex) => {
    const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  };
  const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  const paper = token("paper");
  const paperLight = token("paper-light");
  const paperDeep = token("paper-deep");
  const muted = token("muted");
  const accentDeep = token("accent-deep");
  assert.ok(paper && paperLight && paperDeep && muted && accentDeep);
  for (const bg of [paper, paperLight, paperDeep]) {
    assert.ok(ratio(muted, bg) >= 4.5, `muted on ${bg}: ${ratio(muted, bg).toFixed(2)}`);
    assert.ok(ratio(accentDeep, bg) >= 4.5, `accent-deep on ${bg}: ${ratio(accentDeep, bg).toFixed(2)}`);
  }
});

test("stale copy or claims are not left in the page or methodology", () => {
  const html = readFileSync(join(pub, "index.html"), "utf8");
  assert.ok(!html.includes("Hitachi tops"), "old 1970s leader copy must stay removed");
  assert.ok(!html.includes("1861–2026"), "hero eyebrow must not imply data runs to 2026");
  assert.match(html, /Since 1861 · data to 2024/);
  const method = readFileSync(join(pub, "data", "methodology.md"), "utf8");
  assert.match(method, /three\*\* static JSON files/);
  assert.match(method, /complete organisation and country aggregates/);
});

test("site metadata and static assets are present", () => {
  for (const rel of ["index.html", "styles.css", "js/app.js", "js/charts.js", "favicon.svg", "og/cover.png", "robots.txt", "sitemap.xml", "404.html", "data/methodology.md"]) {
    assert.ok(existsSync(join(pub, rel)), `missing ${rel}`);
  }
  const notFound = readFileSync(join(pub, "404.html"), "utf8");
  assert.ok(!notFound.includes('href="./'), "404 page must use root-absolute asset paths so nested 404 URLs still render");
  assert.ok(notFound.includes('href="/styles.css"'));
  const html = readFileSync(join(pub, "index.html"), "utf8");
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/atlas\.vangolift\.com\/" \/>/);
  assert.match(html, /application\/ld\+json/);
  assert.match(html, /VangoLift/);
});
