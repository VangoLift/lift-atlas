#!/usr/bin/env node
/**
 * Fetch illustrations for the curated landmark patents from Google Patents.
 *
 * Each patent page is read once; the first drawing sheet is downloaded, trimmed
 * and converted to an optimised WebP for the site. Source files are cached under
 * .cache/patents-src. Use HTTPS_PROXY=http://127.0.0.1:7890 if direct Google
 * access is not available.
 */
import { execFileSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const root = join(import.meta.dirname, "..");
const milestones = JSON.parse(readFileSync(join(root, "content", "milestones.json"), "utf8"));
const cacheDir = join(root, ".cache", "patents-src");
const outDir = join(root, "public", "assets", "patents");
mkdirSync(cacheDir, { recursive: true });
mkdirSync(outDir, { recursive: true });

const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.LIFT_PROXY || "";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";
const meta = {};

function curl(url, args = []) {
  const common = ["-sL", "--fail", "--max-time", "60", "-A", UA];
  if (proxy) common.push("-x", proxy);
  return execFileSync("curl", [...common, ...args, url], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function curlTo(url, dest) {
  const common = ["-sL", "--fail", "--max-time", "90", "-A", UA, "-o", dest];
  if (proxy) common.push("-x", proxy);
  execFileSync("curl", [...common, url]);
}

for (const item of milestones) {
  const htmlPath = join(cacheDir, `${item.id}.html`);
  const srcPath = join(cacheDir, `${item.id}.png`);
  const webpPath = join(outDir, `${item.id}.webp`);
  if (!existsSync(htmlPath)) {
    console.log(`↓ page ${item.patentId}`);
    writeFileSync(htmlPath, curl(`https://patents.google.com/patent/${item.patentId}/en`));
    await new Promise((r) => setTimeout(r, 350));
  }
  const html = readFileSync(htmlPath, "utf8");
  const titleMatch = html.match(/<meta name="DC\.title" content="([^"]*)"/);
  const dateMatch = html.match(/<meta name="DC\.date" content="([^"]*)" scheme="issue"/);
  const drawingMatch = html.match(/<meta itemprop="full" content="([^"]+)"/);
  if (!drawingMatch) throw new Error(`No drawing found for ${item.patentId}`);
  const drawingUrl = drawingMatch[1];
  if (!existsSync(srcPath)) {
    console.log(`↓ drawing ${item.patentId}`);
    curlTo(drawingUrl, srcPath);
    await new Promise((r) => setTimeout(r, 300));
  }
  // Strip archive-scan borders: old Patent Office lithographs often have a
  // near-solid black film edge on the bottom/right after white margins are
  // trimmed. Detect thin dark bands attached to an edge, crop them, then trim.
  const trimmedBuf = await sharp(srcPath)
    .flatten({ background: "#ffffff" })
    .trim({ threshold: 6 })
    .png()
    .toBuffer();
  const { data, info } = await sharp(trimmedBuf).grayscale().raw().toBuffer({ resolveWithObject: true });
  const { width: rawW, height: rawH, channels } = info;
  const meanRow = (y) => {
    let sum = 0;
    for (let x = 0; x < rawW; x += 1) sum += data[(y * rawW + x) * channels];
    return sum / rawW / 255;
  };
  const meanCol = (x) => {
    let sum = 0;
    for (let y = 0; y < rawH; y += 1) sum += data[(y * rawW + x) * channels];
    return sum / rawH / 255;
  };
  const darkBand = (mean, n, fromEnd) => {
    let count = 0;
    while (count < n && mean(fromEnd ? n - 1 - count : count) < 0.55) count += 1;
    return count;
  };
  const topBand = Math.min(darkBand(meanRow, rawH, false), Math.floor(rawH * 0.08));
  const bottomBand = Math.min(darkBand(meanRow, rawH, true), Math.floor(rawH * 0.08));
  const leftBand = Math.min(darkBand(meanCol, rawW, false), Math.floor(rawW * 0.08));
  const rightBand = Math.min(darkBand(meanCol, rawW, true), Math.floor(rawW * 0.08));
  let pipeline = sharp(trimmedBuf);
  if (topBand || bottomBand || leftBand || rightBand) {
    const cropW = rawW - leftBand - rightBand;
    const cropH = rawH - topBand - bottomBand;
    if (cropW > rawW * 0.5 && cropH > rawH * 0.5) {
      pipeline = pipeline.extract({ left: leftBand, top: topBand, width: cropW, height: cropH });
    }
  }
  await pipeline
    .trim({ threshold: 6 })
    .resize({ width: 1400, withoutEnlargement: false })
    .webp({ quality: 82, effort: 6 })
    .toFile(webpPath);
  const outStat = await sharp(webpPath).metadata();
  meta[item.id] = {
    patentId: item.patentId,
    pageTitle: titleMatch ? titleMatch[1].trim() : null,
    pageDate: dateMatch ? dateMatch[1] : null,
    drawingUrl,
    asset: `assets/patents/${item.id}.webp`,
    width: outStat.width,
    height: outStat.height,
  };
  console.log(`✓ ${item.id}: ${outStat.width}×${outStat.height}`);
}

writeFileSync(join(root, "content", "patent-assets.json"), JSON.stringify(meta, null, 2) + "\n");
console.log("Wrote content/patent-assets.json");
