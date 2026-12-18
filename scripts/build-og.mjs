#!/usr/bin/env node
/**
 * Build the 1200×630 social share image from the live data snapshot.
 * Renders a local HTML board in headless Chrome (Playwright Core) and saves
 * public/og/cover.png. No network access is required.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const root = join(import.meta.dirname, "..");
const meta = JSON.parse(readFileSync(join(root, "public", "data", "meta.json"), "utf8"));
const fmt = new Intl.NumberFormat("en-US");
const dataUrl = (rel) => pathToFileURL(resolve(root, rel)).href;

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<style>
  @font-face { font-family: 'Fraunces'; font-weight: 600; font-style: normal; src: url('${dataUrl("public/assets/fonts/fraunces-600.woff2")}') format('woff2'); }
  @font-face { font-family: 'Fraunces'; font-weight: 500; font-style: italic; src: url('${dataUrl("public/assets/fonts/fraunces-500.woff2")}') format('woff2'); }
  @font-face { font-family: 'IBM Plex Sans'; font-weight: 400; src: url('${dataUrl("public/assets/fonts/ibm-plex-sans-400.woff2")}') format('woff2'); }
  @font-face { font-family: 'IBM Plex Mono'; font-weight: 500; src: url('${dataUrl("public/assets/fonts/ibm-plex-mono-500.woff2")}') format('woff2'); }
  @font-face { font-family: 'IBM Plex Mono'; font-weight: 400; src: url('${dataUrl("public/assets/fonts/ibm-plex-mono-400.woff2")}') format('woff2'); }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 1200px; height: 630px; overflow: hidden; }
  body {
    background: #f2eee4; color: #171512; position: relative;
    font-family: 'IBM Plex Sans', sans-serif;
  }
  body::before {
    content: ''; position: absolute; inset: 0; opacity: .06;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='180' height='180' filter='url(%23n)'/%3E%3C/svg%3E");
  }
  .frame { position: absolute; inset: 26px; border: 1.5px solid rgba(23,21,18,.4); }
  .inner { position: absolute; inset: 40px 42px 34px; display: flex; gap: 28px; }
  .copy { width: 705px; display: flex; flex-direction: column; }
  .brand-row { display: flex; align-items: center; gap: 16px; }
  .brand-row img { display: block; height: 27px; width: auto; }
  .eyebrow { font-family: 'IBM Plex Mono', monospace; font-weight: 500; font-size: 12px; letter-spacing: 2.6px; text-transform: uppercase; color: #3f3a32; }
  .eyebrow b { color: #e4572e; font-weight: 500; }
  .brand-rule { width: 1px; height: 22px; background: rgba(23,21,18,.3); }
  h1 { margin-top: 16px; font-family: 'Fraunces', Georgia, serif; font-weight: 600; font-size: 88px; line-height: .9; letter-spacing: -3.2px; }
  h1 em { color: #e4572e; font-style: italic; font-weight: 500; }
  .lead { margin-top: 22px; font-size: 22px; line-height: 1.42; color: #3f3a32; max-width: 610px; }
  .lead b { color: #171512; font-weight: 600; }
  .stats { display: flex; gap: 0; margin-top: auto; border-top: 1.5px solid rgba(23,21,18,.4); padding-top: 15px; width: 620px; }
  .stat { flex: 1; border-right: 1px solid rgba(23,21,18,.16); margin-right: 18px; }
  .stat:last-child { border-right: 0; margin-right: 0; }
  .stat span { display: block; font-family: 'IBM Plex Mono', monospace; font-size: 10px; letter-spacing: 1.4px; text-transform: uppercase; color: #746e63; }
  .stat strong { display: block; margin-top: 3px; font-family: 'Fraunces', Georgia, serif; font-weight: 600; font-size: 38px; line-height: 1.05; letter-spacing: -1px; }
  .url { margin-top: 14px; font-family: 'IBM Plex Mono', monospace; font-size: 12px; letter-spacing: 1.4px; color: #746e63; text-transform: uppercase; }
  .plate-wrap { position: relative; flex: 1; margin-top: 12px; margin-right: 14px; }
  .plate-shadow { position: absolute; inset: 0 -4px -8px 10px; background: #e8e1d2; border: 1px solid rgba(23,21,18,.12); transform: rotate(2.2deg); }
  .plate { position: absolute; inset: 0; background: #f8f5ee; border: 1.5px solid rgba(23,21,18,.45); transform: rotate(-1.7deg); padding: 13px 14px 12px; display: flex; flex-direction: column; box-shadow: 0 18px 30px -22px rgba(0,0,0,.45); }
  .plate-top { display: flex; justify-content: space-between; border-bottom: 1px solid rgba(23,21,18,.16); padding-bottom: 8px; font-family: 'IBM Plex Mono', monospace; font-size: 9px; letter-spacing: 1px; color: #746e63; text-transform: uppercase; }
  .plate-img { flex: 1; display: flex; align-items: center; justify-content: center; padding: 8px 4px 2px; overflow: hidden; }
  .plate-img img { height: 100%; width: 100%; object-fit: contain; mix-blend-mode: multiply; filter: contrast(1.05) sepia(.08); }
  .plate-cap { border-top: 1px solid rgba(23,21,18,.16); padding-top: 8px; }
  .plate-cap strong { display: block; font-family: 'Fraunces', Georgia, serif; font-style: italic; font-weight: 500; font-size: 15px; line-height: 1.2; }
  .plate-cap span { display: block; margin-top: 2px; font-family: 'IBM Plex Mono', monospace; font-size: 8.5px; letter-spacing: .5px; color: #746e63; }
  .stamp { position: absolute; right: -12px; bottom: 46px; border: 2px solid #e4572e; background: rgba(248,245,238,.88); color: #c53f1b; font-family: 'IBM Plex Mono', monospace; font-size: 9px; font-weight: 500; letter-spacing: 1.6px; line-height: 1.35; text-align: center; padding: 6px 7px; transform: rotate(-7deg); }
</style></head>
<body>
  <div class="frame"></div>
  <div class="inner">
    <div class="copy">
      <div class="brand-row">
        <img src="${dataUrl("public/brand/vangolift-logo.svg")}" alt="VangoLift" width="558" height="100" />
        <span class="brand-rule" aria-hidden="true"></span>
        <p class="eyebrow">Lift Atlas <b>·</b> An open-data portrait</p>
      </div>
      <h1>165 years of<br /><em>elevator</em> patents.</h1>
      <p class="lead"><b>${fmt.format(meta.totals.patents)} US elevator patents</b> granted 1976–2024, five technology themes, and <b>${meta.totals.landmarks} landmark inventions</b> from Otis's 1861 safety brake to machine-learning dispatchers.</p>
      <div class="stats">
        <div class="stat"><span>US grants counted</span><strong>${fmt.format(meta.totals.patents)}</strong></div>
        <div class="stat"><span>Landmark patents</span><strong>${meta.totals.landmarks}</strong></div>
        <div class="stat"><span>Technology themes</span><strong>${meta.themes.length}</strong></div>
      </div>
      <p class="url">atlas.vangolift.com</p>
    </div>
    <div class="plate-wrap">
      <div class="plate-shadow"></div>
      <div class="plate">
        <div class="plate-top"><span>Plate 01 / ${meta.totals.landmarks}</span><span>U.S. Patent 31,128</span></div>
        <div class="plate-img"><img src="${dataUrl("public/assets/patents/otis-1861.webp")}" alt="" /></div>
        <div class="plate-cap"><strong>Improvement in hoisting apparatus</strong><span>E. G. Otis · granted 15 Jan 1861</span></div>
      </div>
      <span class="stamp">SAFETY<br />BRAKE</span>
    </div>
  </div>
</body></html>`;

mkdirSync(join(root, ".cache"), { recursive: true });
mkdirSync(join(root, "public", "og"), { recursive: true });
const tmpHtml = join(root, ".cache", "og.html");
writeFileSync(tmpHtml, html);

const executablePath = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ["--no-sandbox", "--allow-file-access-from-files", "--disable-dev-shm-usage"],
});
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(tmpHtml).href, { waitUntil: "load" });
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(300);
await page.screenshot({ path: join(root, "public", "og", "cover.png"), type: "png" });
await browser.close();
console.log("✓ wrote public/og/cover.png");
