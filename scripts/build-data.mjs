#!/usr/bin/env node
/**
 * Build the Atlas data snapshot from the PatentsView final release tables.
 *
 * Pipeline (offline, reproducible):
 *   1. Read CPC classifications (g_cpc_current) and keep B66B records.
 *   2. Derive the "elevator" universe: B66B records excluding escalator /
 *      moving-walkway groups. Each patent gets a primary theme from its
 *      first-listed elevator CPC subgroup.
 *   3. Join granted-patent metadata (g_patent), organisations and assignee
 *      locations (g_assignee_disambiguated, g_location_disambiguated).
 *   4. Aggregate by grant year and decade, normalise major assignee brands,
 *      and emit compact JSON/CSV for the static site.
 *
 * Intermediate filtered tables are cached in .cache/work so repeated builds
 * are fast. Delete .cache/work to recompute from the raw archives.
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import readline from "node:readline";

const root = join(import.meta.dirname, "..");
const raw = join(root, ".cache", "raw");
const work = join(root, ".cache", "work");
const out = join(root, "public", "data");
mkdirSync(work, { recursive: true });
mkdirSync(out, { recursive: true });

const SNAPSHOT = "2024-12-31";
const ZENODO_DOI = "10.5281/zenodo.15783125";
const ESCALATOR_GROUPS = new Set(["21", "23", "25", "27", "29", "31", "2023"]);
const ELEVATOR_GROUPS = new Set(["1", "3", "5", "7", "9", "11", "13", "15", "17", "19", "20", "2009", "2201"]);

export const THEMES = [
  {
    key: "control",
    label: "Control & signalling",
    short: "Control",
    groups: ["1", "3", "2201"],
    color: "#2457C5",
    description: "Call registration, dispatch, group control, motion logic and signalling — the elevator's brain and nervous system.",
  },
  {
    key: "safety",
    label: "Safety & braking",
    short: "Safety",
    groups: ["5"],
    color: "#E4572E",
    description: "Overspeed governors, brakes, buffers, door interlocks, rescue and monitoring devices — everything that stops a bad day.",
  },
  {
    key: "doors",
    label: "Doors & gates",
    short: "Doors",
    groups: ["13"],
    color: "#B98A1E",
    description: "Car doors, landing doors, gates, operators and door-control logic: the interface between car and building.",
  },
  {
    key: "drive",
    label: "Drive, ropes & hoistway",
    short: "Drive & hoistway",
    groups: ["7", "11", "15", "17", "19"],
    color: "#2A7A6B",
    description: "Traction machines, ropes, sheaves, guides, car frames, counterweights, buffers and hoistway equipment.",
  },
  {
    key: "types",
    label: "Lift types & layouts",
    short: "Types",
    groups: ["9", "20", "2009"],
    color: "#7A4A8C",
    description: "Different kinds of lifts and arrangements: hydraulic, inclined, double-deck, multi-car, modernisation and special layouts.",
  },
];
const GROUP_TO_THEME = new Map();
for (const theme of THEMES) for (const g of theme.groups) GROUP_TO_THEME.set(g, theme.key);

export function parseTsvLine(line) {
  // PatentsView files are tab-separated with double-quoted non-numeric fields.
  return line.split("\t").map((v) => v.replace(/^"|"$/g, ""));
}

function streamUnzip(zipName, onLine) {
  return new Promise((resolve, reject) => {
    const child = spawn("unzip", ["-p", join(raw, zipName)], { stdio: ["ignore", "pipe", "inherit"] });
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", onLine);
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`unzip ${zipName} exited ${code}`))));
  });
}

// --- 1. CPC filtering ------------------------------------------------------
let cpc = null;
const cpcCache = join(work, "b66b.json");
if (existsSync(cpcCache)) {
  cpc = JSON.parse(readFileSync(cpcCache, "utf8"));
  console.log(`↺ loaded CPC cache (${Object.keys(cpc.patents).length} patents)`);
} else {
  console.log("… scanning g_cpc_current.tsv for CPC B66B");
  const patents = {};
  let lineNo = 0;
  await streamUnzip("g_cpc_current.tsv.zip", (line) => {
    lineNo += 1;
    if (lineNo === 1) return;
    const cols = parseTsvLine(line);
    if (cols[4] !== "B66B") return;
    const patentId = cols[0];
    const seq = Number(cols[1]);
    const group = cols[5];
    const match = group.match(/^B66B(\d+)\//);
    if (!match) return;
    const code = match[1];
    const entry = (patents[patentId] ||= { cpc: [] });
    entry.cpc.push([seq, code, group]);
  });
  const flat = {};
  for (const [id, v] of Object.entries(patents)) {
    const elevator = v.cpc.filter(([, code]) => !ESCALATOR_GROUPS.has(code) && ELEVATOR_GROUPS.has(code));
    const escalator = v.cpc.filter(([, code]) => ESCALATOR_GROUPS.has(code));
    if (elevator.length === 0 && escalator.length === 0) continue;
    elevator.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
    const primaryCode = elevator[0]?.[1];
    flat[id] = {
      elevator: elevator.length > 0,
      escalator: escalator.length > 0,
      codes: elevator.map(([, code]) => code),
      groups: elevator.map(([, , g]) => g),
      theme: primaryCode ? GROUP_TO_THEME.get(primaryCode) || null : null,
    };
  }
  cpc = { patents: flat };
  writeFileSync(cpcCache, JSON.stringify(cpc));
  console.log(`✓ CPC B66B: ${Object.keys(flat).length} patents (${Object.values(flat).filter((p) => p.elevator).length} elevator)`);
}

const elevatorIds = new Set(Object.entries(cpc.patents).filter(([, v]) => v.elevator).map(([id]) => id));

// --- 2. Granted-patent metadata -------------------------------------------
let patents = null;
const patentsCache = join(work, "patents.json");
if (existsSync(patentsCache)) {
  patents = JSON.parse(readFileSync(patentsCache, "utf8"));
  console.log(`↺ loaded patent metadata cache (${Object.keys(patents).length})`);
} else {
  console.log("… scanning g_patent.tsv");
  const found = {};
  let lineNo = 0;
  await streamUnzip("g_patent.tsv.zip", (line) => {
    lineNo += 1;
    if (lineNo === 1) return;
    const cols = parseTsvLine(line);
    const id = cols[0];
    if (!elevatorIds.has(id)) return;
    if (cols[6] === "1") return; // withdrawn
    const title = cols[3].replace(/\s+/g, " ").trim();
    found[id] = { date: cols[2], title, kind: cols[4], type: cols[1] };
  });
  patents = found;
  writeFileSync(patentsCache, JSON.stringify(patents));
  console.log(`✓ patent metadata rows: ${Object.keys(patents).length}`);
}

// --- 3. Assignees and locations -------------------------------------------
let locations = null;
const locCache = join(work, "locations.json");
if (existsSync(locCache)) {
  locations = JSON.parse(readFileSync(locCache, "utf8"));
} else {
  console.log("… reading g_location_disambiguated.tsv");
  locations = {};
  let lineNo = 0;
  await streamUnzip("g_location_disambiguated.tsv.zip", (line) => {
    lineNo += 1;
    if (lineNo === 1) return;
    const cols = parseTsvLine(line);
    locations[cols[0]] = cols[3] || "";
  });
  writeFileSync(locCache, JSON.stringify(locations));
}

let assignees = null;
const assigneesCache = join(work, "assignees.json");
if (existsSync(assigneesCache)) {
  assignees = JSON.parse(readFileSync(assigneesCache, "utf8"));
  console.log(`↺ loaded assignee cache (${Object.keys(assignees).length})`);
} else {
  console.log("… scanning g_assignee_disambiguated.tsv");
  const found = {};
  let lineNo = 0;
  await streamUnzip("g_assignee_disambiguated.tsv.zip", (line) => {
    lineNo += 1;
    if (lineNo === 1) return;
    const cols = parseTsvLine(line);
    const id = cols[0];
    if (!elevatorIds.has(id)) return;
    const org = cols[5].trim();
    const type = cols[6];
    const location = cols[7];
    (found[id] ||= []).push({ seq: Number(cols[1]), org, type, country: locations[location] || "" });
  });
  assignees = found;
  writeFileSync(assigneesCache, JSON.stringify(assignees));
  console.log(`✓ assignee rows attached to ${Object.keys(assignees).length} patents`);
}

// --- 4. Normalise assignee organisations ----------------------------------
const ORG_ACRONYMS = new Set([
  "LLC", "LTD", "GMBH", "AG", "CO", "INC", "CORP", "KG", "AB", "OY", "OYJ", "BV", "NV", "SA",
  "SAS", "SPA", "SRL", "LP", "LLP", "PLC", "USA", "US", "UK", "IBM", "R&D", "SE", "KK", "PTE",
  "II", "III", "IV", "A/S", "AS",
]);

function tidyOrgName(name) {
  const cleaned = name.replace(/\s+/g, " ").trim();
  if (cleaned !== cleaned.toUpperCase()) return cleaned;
  return cleaned
    .toLowerCase()
    .split(" ")
    .map((word, index) => {
      const bare = word.replace(/[^a-z0-9]/g, "");
      if (ORG_ACRONYMS.has(word) || ORG_ACRONYMS.has(bare.toUpperCase())) return word.toUpperCase();
      if (index === 0 || !/^(and|of|the|for)$/.test(word)) return word.charAt(0).toUpperCase() + word.slice(1);
      return word;
    })
    .join(" ");
}

export function canonicalCompany(rawName) {
  const s = rawName
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return null;
  if (/\botis\b/.test(s)) return "Otis";
  if (/schindler/.test(s) || /\binventio\b/.test(s)) return "Schindler";
  if (/thyssen/.test(s) || /\btk elevator\b/.test(s) || /\btke elevator\b/.test(s)) return "TK Elevator";
  if (/\bkone\b/.test(s)) return "KONE";
  if (/mitsubishi/.test(s)) return "Mitsubishi Electric";
  if (/hitachi/.test(s)) return "Hitachi";
  if (/fujitec/.test(s)) return "Fujitec";
  if (/hyundai elevator/.test(s)) return "Hyundai Elevator";
  if (/toshiba/.test(s)) return "Toshiba";
  // Every other named organisation is kept once, with consonant casing tidied.
  return tidyOrgName(rawName);
}

const rawOrgCounts = new Map();
const companyByPatent = new Map();
for (const [id, rows] of Object.entries(assignees)) {
  const set = new Set();
  for (const row of rows) {
    if (row.org) {
      rawOrgCounts.set(row.org, (rawOrgCounts.get(row.org) || 0) + 1);
      const c = canonicalCompany(row.org);
      if (c) set.add(c);
    }
  }
  if (set.size) companyByPatent.set(id, [...set]);
}
if (process.argv.includes("--debug-orgs")) {
  console.log("Top raw organisations:");
  for (const [name, n] of [...rawOrgCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 35)) {
    console.log(`${String(n).padStart(4)}  ${name}  -> ${canonicalCompany(name) || "—"}`);
  }
}

// --- 5. Aggregate ---------------------------------------------------------
const rows = [];
const themeTotals = Object.fromEntries(THEMES.map((t) => [t.key, 0]));
const allCompanies = new Map();
const allCountries = new Map();
const companyThemeCounts = new Map();
const companyYearCounts = new Map();
const themeCompanyCounts = new Map(THEMES.map((t) => [t.key, new Map()]));
for (const [id, cpcEntry] of Object.entries(cpc.patents)) {
  if (!cpcEntry.elevator) continue;
  const patent = patents[id];
  if (!patent) continue;
  const year = Number(patent.date.slice(0, 4));
  if (!Number.isFinite(year)) continue;
  const theme = cpcEntry.theme;
  if (!theme) continue;
  const companies = companyByPatent.get(id) || [];
  const assigneeRows = assignees[id] || [];
  const country = assigneeRows.find((r) => r.country)?.country || "";
  rows.push({ id, year, theme, companies, country, title: patent.title, date: patent.date });
  themeTotals[theme] += 1;
  if (country) allCountries.set(country, (allCountries.get(country) || 0) + 1);
  for (const c of companies) {
    allCompanies.set(c, (allCompanies.get(c) || 0) + 1);
    const themeMap = companyThemeCounts.get(c) || new Map();
    themeMap.set(theme, (themeMap.get(theme) || 0) + 1);
    companyThemeCounts.set(c, themeMap);
    const yearMap = companyYearCounts.get(c) || new Map();
    yearMap.set(year, (yearMap.get(year) || 0) + 1);
    companyYearCounts.set(c, yearMap);
    const tc = themeCompanyCounts.get(theme);
    tc.set(c, (tc.get(c) || 0) + 1);
  }
}

rows.sort((a, b) => a.date.localeCompare(b.date) || Number(a.id) - Number(b.id));
const years = [...new Set(rows.map((r) => r.year))].sort((a, b) => a - b);
const firstYear = years[0];
const lastYear = years[years.length - 1];

const yearMap = new Map();
for (let y = firstYear; y <= lastYear; y += 1) {
  yearMap.set(y, { year: y, total: 0, themes: Object.fromEntries(THEMES.map((t) => [t.key, 0])) });
}
for (const r of rows) {
  const bucket = yearMap.get(r.year);
  bucket.total += 1;
  bucket.themes[r.theme] += 1;
}
const yearSeries = [...yearMap.values()];

function decadeKey(year) {
  return `${Math.floor(year / 10) * 10}s`;
}
const decadeMap = new Map();
for (const r of rows) {
  const key = decadeKey(r.year);
  const d = decadeMap.get(key) || {
    key,
    start: Math.floor(r.year / 10) * 10,
    end: Math.floor(r.year / 10) * 10 + 9,
    total: 0,
    themes: Object.fromEntries(THEMES.map((t) => [t.key, 0])),
    companies: new Map(),
  };
  d.total += 1;
  d.themes[r.theme] += 1;
  for (const c of r.companies) d.companies.set(c, (d.companies.get(c) || 0) + 1);
  decadeMap.set(key, d);
}
const topCompaniesOverall = [...allCompanies.entries()]
  .map(([name, count]) => ({ name, count, share: Number((count / rows.length).toFixed(4)) }))
  .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
const companyTotals = topCompaniesOverall;
const decades = [...decadeMap.values()]
  .sort((a, b) => a.start - b.start)
  .map((d) => ({
    key: d.key,
    start: d.start,
    end: d.end,
    total: d.total,
    themes: d.themes,
    topCompanies: [...d.companies.entries()]
      .map(([name, count]) => ({ name, count, share: Number((count / d.total).toFixed(3)) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  }));
const countries = [...allCountries.entries()]
  .map(([code, count]) => ({ code, count, share: Number((count / rows.length).toFixed(4)) }))
  .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));

export function companySlug(name) {
  const tokens = name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => !["company", "llc", "inc", "ltd", "corp", "corporation", "co"].includes(t));
  return tokens.join("-");
}

const detailCompanies = companyTotals.filter((c) => c.count >= 100);
const companyProfiles = Object.fromEntries(
  detailCompanies.map((c) => {
    const themeMap = companyThemeCounts.get(c.name) || new Map();
    const yearMap = companyYearCounts.get(c.name) || new Map();
    const themes = Object.fromEntries(THEMES.map((t) => [t.key, themeMap.get(t.key) || 0]));
    const yearCounts = yearSeries.map((y) => ({ year: y.year, count: yearMap.get(y.year) || 0 }));
    const peak = yearCounts.reduce((best, row) => (row.count > best.count ? row : best), yearCounts[0]);
    return [
      c.name,
      {
        name: c.name,
        slug: companySlug(c.name),
        count: c.count,
        share: c.share,
        themes,
        years: yearCounts,
        peakYear: peak?.count ? peak.year : null,
        peakCount: peak?.count || 0,
      },
    ];
  }),
);
const themeCompanies = Object.fromEntries(
  THEMES.map((t) => [
    t.key,
    [...themeCompanyCounts.get(t.key).entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 12),
  ]),
);

// --- 6. Write outputs ------------------------------------------------------
const meta = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  project: {
    name: "Lift Atlas",
    shortName: "Lift Atlas",
    tagline: "165 years of elevator invention, counted and drawn from open patent data.",
  },
  dataset: {
    snapshot: SNAPSHOT,
    sourceName: "USPTO PatentsView final metadata release (data through 2024-12-31)",
    sourceDoi: ZENODO_DOI,
    sourceUrl: "https://zenodo.org/records/15783125",
    sourceLicense: "Public domain / U.S. Government work; Zenodo record distributes USPTO PatentsView metadata",
    analysisLicense: "CC BY 4.0 for the Atlas aggregates and charts",
    universe:
      "US granted patents with at least one current CPC subgroup in B66B 1/00–19/00 (elevators), excluding escalator and moving-walkway groups (B66B 21/00–31/00).",
    classification: "Current CPC classifications from the PatentsView 2024-12-31 final release.",
    timeAxis: "Patent grant year (patent_date), 1976–2024.",
    countingUnit: "A granted patent, counted once in its first-listed elevator CPC subgroup's theme.",
    themes:
      "Primary theme = theme of the first-listed elevator CPC subgroup (lowest CPC sequence) on the patent.",
    companyNote:
      "Company counts include patents assigned to the named organisation as any assignee. Selected major groups are mapped to parent brands (Otis, Schindler incl. Inventio AG, KONE, TK Elevator incl. thyssenkrupp, Mitsubishi Electric, Hitachi, Toshiba, Fujitec, Hyundai Elevator); all other organisations appear as named in the disambiguated source.",
    coverageNote:
      "The statistical series covers US grants from 1976 onward. Landmark patents before 1976 are curated separately from public patent records and are not part of the statistical totals.",
    knownLimits: [
      "CPC classification is assigned after grant and is not perfect; a patent can span several themes and is counted in one primary theme here.",
      "The dataset reflects US granted patents only; applications, non-US filings and pre-1976 US grants are not counted in the statistical series.",
      "Assignee country reflects the first assignee's disambiguated location, not where the invention was made.",
      "Recent grant years under-represent applications still in prosecution.",
    ],
  },
  totals: {
    patents: rows.length,
    firstYear,
    lastYear,
    themes: themeTotals,
    organizations: allCompanies.size,
    countriesSeen: allCountries.size,
    landmarks: 0,
  },
  themes: THEMES,
};

const milestones = JSON.parse(readFileSync(join(root, "content", "milestones.json"), "utf8"));
const assets = existsSync(join(root, "content", "patent-assets.json"))
  ? JSON.parse(readFileSync(join(root, "content", "patent-assets.json"), "utf8"))
  : {};
const assetByPatentId = new Map(Object.entries(assets).map(([id, v]) => [v.patentId, { id, ...v }]));
const milestoneRows = milestones
  .map((m) => {
    const asset = assetByPatentId.get(m.patentId);
    return {
      ...m,
      year: Number(m.date.slice(0, 4)),
      drawing: asset ? asset.asset : null,
      drawingWidth: asset?.width ?? null,
      drawingHeight: asset?.height ?? null,
      company: m.assignee && m.assignee !== "—" ? canonicalCompany(m.assignee) : null,
    };
  })
  .sort((a, b) => a.date.localeCompare(b.date));

const milestoneCount = milestoneRows.length;
const earliestLandmark = milestoneRows[0]?.year ?? null;
meta.totals.landmarks = milestoneCount;
meta.totals.earliestLandmark = earliestLandmark;
meta.landmarkRange = {
  first: earliestLandmark,
  last: milestoneRows[milestoneRows.length - 1]?.year ?? null,
};

writeFileSync(
  join(out, "meta.json"),
  JSON.stringify(
    {
      schemaVersion: meta.schemaVersion,
      generatedAt: meta.generatedAt,
      project: meta.project,
      dataset: meta.dataset,
      totals: meta.totals,
      landmarkRange: meta.landmarkRange,
      themes: THEMES.map(({ key, label, short, color, description, groups }) => ({
        key,
        label,
        short,
        color,
        description,
        groups,
      })),
    },
    null,
    2,
  ) + "\n",
);
writeFileSync(
  join(out, "aggregates.json"),
  JSON.stringify(
    {
      years: yearSeries,
      decades,
      companies: {
        overall: companyTotals,
        byDecade: Object.fromEntries(decades.map((d) => [d.key, d.topCompanies])),
        profiles: companyProfiles,
      },
      themeCompanies,
      countries,
    },
    null,
    2,
  ) + "\n",
);
writeFileSync(join(out, "milestones.json"), JSON.stringify(milestoneRows, null, 2) + "\n");

const csvHeader = ["year", "total", ...THEMES.map((t) => t.key)].join(",");
const csvRows = yearSeries.map((y) => [y.year, y.total, ...THEMES.map((t) => y.themes[t.key])].join(","));
writeFileSync(join(out, "lift-patents-annual.csv"), [csvHeader, ...csvRows].join("\n") + "\n");
if (existsSync(join(root, "docs", "methodology.md"))) {
  copyFileSync(join(root, "docs", "methodology.md"), join(out, "methodology.md"));
}

console.log(`✓ built ${rows.length} US elevator grants, ${firstYear}–${lastYear}`);
console.log("  themes:", themeTotals);
console.log("  top companies:", companyTotals.slice(0, 8).map((c) => `${c.name}:${c.count}`).join(", "));
console.log(`  landmarks: ${milestoneCount} (${earliestLandmark}–${meta.landmarkRange.last})`);
