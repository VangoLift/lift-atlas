#!/usr/bin/env node
/**
 * Download the public PatentsView final-release tables used by the Atlas.
 *
 * Source: USPTO PatentsView final metadata release (data through 2024-12-31),
 * Zenodo record 15783125 — https://doi.org/10.5281/zenodo.15783125
 * Files are cached in .cache/raw and verified against the record's md5 sums.
 */
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, statSync } from "node:fs";
import { readFile, rename, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

const RECORD = "15783125";
const API = `https://zenodo.org/api/records/${RECORD}`;
const RAW_DIR = join(import.meta.dirname, "..", ".cache", "raw");
const FILES = [
  "g_patent.tsv.zip",
  "g_cpc_current.tsv.zip",
  "g_cpc_title.tsv.zip",
  "g_assignee_disambiguated.tsv.zip",
  "g_location_disambiguated.tsv.zip",
];

mkdirSync(RAW_DIR, { recursive: true });

const recordRes = await fetch(API);
if (!recordRes.ok) {
  throw new Error(`Zenodo API returned ${recordRes.status}`);
}
const record = await recordRes.json();
const byName = new Map(record.files.map((f) => [f.key, f]));

async function md5(path) {
  const hash = createHash("md5");
  hash.update(await readFile(path));
  return hash.digest("hex");
}

for (const name of FILES) {
  const meta = byName.get(name);
  if (!meta) throw new Error(`File ${name} missing from Zenodo record`);
  const target = join(RAW_DIR, name);
  if (existsSync(target)) {
    const size = statSync(target).size;
    if (size === meta.size && (await md5(target)) === meta.checksum.replace(/^md5:/, "")) {
      console.log(`✓ cached ${name} (${(meta.size / 1e6).toFixed(1)} MB)`);
      continue;
    }
  }
  const tmp = `${target}.part`;
  console.log(`↓ ${name} (${(meta.size / 1e6).toFixed(1)} MB)`);
  const res = await fetch(`https://zenodo.org/records/${RECORD}/files/${name}?download=1`);
  if (!res.ok || !res.body) throw new Error(`Download failed for ${name}: ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
  const digest = await md5(tmp);
  if (digest !== meta.checksum.replace(/^md5:/, "")) {
    await unlink(tmp);
    throw new Error(`Checksum mismatch for ${name}: got ${digest}`);
  }
  await rename(tmp, target);
  console.log(`✓ ${basename(target)} verified`);
}

console.log("\nRecord metadata saved for build:");
console.log(JSON.stringify({ title: record.metadata.title, publication_date: record.metadata.publication_date, doi: record.doi }, null, 2));
