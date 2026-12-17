import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { chromium } from "playwright-core";

const root = join(import.meta.dirname, "..");
const evidence = join(root, ".opencode", "verify");
mkdirSync(evidence, { recursive: true });

const PORT = 4325;
const BASE = `http://127.0.0.1:${PORT}/`;
const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const meta = JSON.parse(readFileSync(join(root, "public", "data", "meta.json"), "utf8"));

let server;
let browser;

async function waitForServer() {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error("Dev server did not start");
}

before(async () => {
  server = spawn(process.execPath, ["scripts/serve.mjs", String(PORT)], { cwd: root, stdio: "ignore" });
  await waitForServer();
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
});

after(async () => {
  await browser?.close();
  server?.kill();
});

async function openPage({ viewport = { width: 1440, height: 1000 }, contextOptions = {}, url = BASE, waitForApp = true } = {}) {
  const context = await browser.newContext({ viewport, ...contextOptions });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("requestfailed", (req) => errors.push(`requestfailed: ${req.url()} ${req.failure()?.errorText}`));
  await page.goto(url, { waitUntil: "networkidle" });
  if (waitForApp) await page.waitForFunction(() => window.__liftAtlas?.ready === true, { timeout: 10000 });
  return { context, page, errors };
}

async function centerOn(page, selector) {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    const r = el.getBoundingClientRect();
    window.scrollTo(0, window.scrollY + r.top + r.height / 2 - window.innerHeight / 2);
  }, selector);
}

test("desktop loads with real data, theme band and landmark gallery", async () => {
  const { context, page, errors } = await openPage();
  try {
    assert.equal(await page.title(), "Lift Atlas — 165 years of elevator invention");
    assert.equal(await page.locator('[data-stat="patents"]').first().textContent(), "7,548");
    assert.equal(await page.locator('[data-stat="landmarks"]').first().textContent(), "18");
    assert.equal(await page.locator('[data-stat="themes"]').first().textContent(), "5");
    for (const theme of meta.themes) {
      assert.equal(await page.locator(`[data-theme-count="${theme.key}"]`).textContent(), new Intl.NumberFormat("en-US").format(meta.totals.themes[theme.key]));
    }
    assert.equal(await page.locator(".plate-card").count(), 18);
    assert.equal(await page.locator("#explore-chart .area").count(), 5);
    assert.equal(await page.locator("#side-total").textContent(), "7,548");
    assert.equal(await page.locator("#side-avg").textContent(), "154");
    // First plate's drawing has loaded and has alt text.
    const firstImg = page.locator(".plate-card img").first();
    await firstImg.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => {
      const img = document.querySelector(".plate-card img");
      return img && img.complete && img.naturalWidth > 0;
    });
    assert.ok((await firstImg.getAttribute("alt")).length > 20);
    // Accessible controls have labels, dialog is labelled.
    assert.equal(await page.locator("#plate-modal").getAttribute("aria-labelledby"), "modal-title");
    assert.equal(await page.locator("#explore-chart").getAttribute("tabindex"), "0");
    assert.equal(errors.length, 0, `console/page errors: ${errors.join("; ")}`);
    await page.screenshot({ path: join(evidence, "desktop-hero.png") });
  } finally {
    await context.close();
  }
});

test("scrollytelling updates the sticky chart for the data chapters", async () => {
  const { context, page, errors } = await openPage();
  try {
    // Prologue initially.
    assert.equal(await page.locator("#story-panel-prologue").isVisible(), true);
    assert.equal(await page.locator("#story-panel-data").isHidden(), true);
    assert.equal(await page.locator("#prologue-rail .prologue-item").count(), 8);

    await centerOn(page, '.chapter[data-chapter="2"]');
    await page.waitForFunction(() => window.__liftAtlas.activeChapterIndex === 2, { timeout: 4000 });
    assert.equal(await page.locator("#story-era-label").textContent(), "1990–2009");
    assert.equal(await page.locator("#story-big-stat").textContent(), "123");
    assert.equal(await page.locator("#story-total-stat").textContent(), "2,453");
    assert.equal(await page.locator("#story-panel-data").isVisible(), true);
    assert.equal(await page.locator("#story-chart .area").count(), 5);
    assert.match(await page.locator("#story-chart").getAttribute("aria-label"), /1990–2009/);
    await page.screenshot({ path: join(evidence, "desktop-story-1990s.png") });

    await centerOn(page, '.chapter[data-chapter="4"]');
    await page.waitForFunction(() => window.__liftAtlas.activeChapterIndex === 4, { timeout: 4000 });
    assert.equal(await page.locator("#story-era-label").textContent(), "2020–2024");
    assert.equal(await page.locator("#story-big-stat").textContent(), "350");
    assert.equal(await page.locator("#story-total-stat").textContent(), "1,748");

    // Scrolling to chapter 4 highlights all themes and shows the peak annotation.
    assert.ok((await page.locator("#story-chart").innerHTML()).includes("2024"));
    assert.equal(errors.length, 0, `console/page errors: ${errors.join("; ")}`);
  } finally {
    await context.close();
  }
});

test("explorer filters, metric toggle, keyboard tooltip, share link, poster export and presets work", async () => {
  const { context, page, errors } = await openPage({
    contextOptions: { acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] },
  });
  try {
    await page.locator("#explore").scrollIntoViewIfNeeded();

    // Decade filter
    await page.locator('#decade-chips button[data-decade="1990s"]').click();
    assert.equal(await page.locator("#side-title").textContent(), "The 1990s");
    assert.equal(await page.locator("#side-total").textContent(), "1,221");
    assert.equal(await page.locator("#side-avg").textContent(), "122");
    assert.equal(new URL(page.url()).search, "?view=1990s");
    assert.match(await page.locator("#side-leaders").innerText(), /Otis\s+419/);
    const xTicks = await page.locator("#explore-chart .chart-axis text").allTextContents();
    assert.ok(xTicks.includes("1990") && xTicks.includes("1999"), `expected 1990..1999 ticks, got ${xTicks}`);
    assert.equal(await page.locator('#decade-chips button[data-decade="1990s"]').getAttribute("aria-pressed"), "true");

    // Share metric: values stay within 0..100%.
    await page.locator('[data-metric="share"]').click();
    assert.equal(new URL(page.url()).searchParams.get("metric"), "share");
    const yTicks = await page.locator("#explore-chart .chart-grid text").allTextContents();
    assert.deepEqual(yTicks, ["0%", "25%", "50%", "75%", "100%"]);
    const areaD = await page.locator("#explore-chart .area-control").getAttribute("d");
    assert.ok(!/-\d/.test(areaD), "share chart coordinates must stay inside the plot");
    assert.match(await page.locator("#explore-chart").getAttribute("aria-label"), /shares of each year/);

  // A "share of year" is the theme's share of ALL grants in that year.
    await page.locator("#explore-chart").focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator("#explore-tooltip").isVisible(), true);
    let tooltipText = await page.locator("#explore-tooltip").innerText();
    assert.match(tooltipText, /1991 · 129 US grants/);
    assert.match(tooltipText, /Control\s+44\.2% · 57/);
    assert.match(tooltipText, /Safety\s+15\.5% · 20/);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#explore-tooltip").isVisible(), false);

    // Theme toggle removes a layer and updates side totals.
    await page.locator('#theme-toggles button[data-theme="safety"]').click();
    assert.equal(await page.locator("#explore-chart .area").count(), 4);
    assert.equal(await page.locator("#side-total").textContent(), "1,059");
    assert.match(new URL(page.url()).searchParams.get("themes"), /^control,doors,drive,types$/);
    assert.equal(await page.locator('#theme-toggles button[data-theme="safety"]').getAttribute("aria-pressed"), "false");

    // Trying to hide the last remaining theme is blocked.
    for (const key of ["control", "doors", "drive"]) {
      await page.locator(`#theme-toggles button[data-theme="${key}"]`).click();
    }
    assert.equal(await page.locator("#explore-chart .area").count(), 1);
    await page.locator('#theme-toggles button[data-theme="types"]').click();
    assert.equal(await page.locator("#explore-chart .area").count(), 1);
    assert.match(await page.locator("#toast").textContent(), /Keep at least one theme/);

    // Copy view link
    await page.locator("#copy-view").click();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(clip, `http://127.0.0.1:${PORT}/?view=1990s&metric=share&themes=types#explore`);
    assert.equal(await page.locator("#toast").textContent(), "View link copied to clipboard.");

    // Poster download
    const downloadPromise = page.waitForEvent("download");
    await page.locator("#export-poster").click();
    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), "lift-atlas-1990s-share.png");
    const posterPath = join(evidence, "poster-export.png");
    await download.saveAs(posterPath);
    const info = await sharp(posterPath).metadata();
    assert.equal(info.format, "png");
    assert.equal(info.width, 1600);
    assert.equal(info.height, 2000);
    assert.equal(await page.locator("#toast").textContent(), "Poster exported as PNG.");

    // Keyboard tooltip on the chart: with only "types" visible, the displayed
    // share is still types ÷ all 1991 grants (13 ÷ 129 = 10.1%), not 100%.
    await page.locator("#explore-chart").focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator("#explore-tooltip").isVisible(), true);
    tooltipText = await page.locator("#explore-tooltip").innerText();
    assert.match(tooltipText, /1991 · 129 US grants/);
    assert.match(tooltipText, /Types\s+10\.1% · 13/);
    assert.doesNotMatch(tooltipText, /100(\.0)?%/);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#explore-tooltip").isVisible(), false);

    // Preset link in chapter 4: 2010s + safety only
    await page.locator('.chapter[data-chapter="3"] a[data-explore-preset]').click();
    await page.waitForFunction(() => window.__liftAtlas.explore.view === "2010s");
    assert.equal(await page.locator("#explore-chart .area").count(), 1);
    assert.equal(await page.locator("#side-total").textContent(), "493");
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("view"), "2010s");
    assert.equal(params.get("themes"), "safety");
    assert.equal(params.get("metric"), "share");

    // All chip resets the period and restores all themes.
    await page.locator('#decade-chips button[data-decade="all"]').click();
    assert.equal(await page.locator("#explore-chart .area").count(), 5);
    assert.equal(await page.locator("#side-total").textContent(), "7,548");
    assert.equal(new URL(page.url()).searchParams.get("themes"), null);
    assert.equal(errors.length, 0, `console/page errors: ${errors.join("; ")}`);
    await page.screenshot({ path: join(evidence, "desktop-explorer.png") });
  } finally {
    await context.close();
  }
});

test("URL state rehydrates the explorer on load", async () => {
  const { context, page, errors } = await openPage({ url: `${BASE}?view=1980s&themes=safety,doors` });
  try {
    assert.equal(await page.locator('#decade-chips button[data-decade="1980s"]').getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator("#explore-chart .area").count(), 2);
    assert.equal(await page.locator("#side-total").textContent(), "169"); // 104 safety + 65 doors
    assert.equal(await page.locator("#side-title").textContent(), "2 themes · 1980s");
    assert.equal(errors.length, 0);
  } finally {
    await context.close();
  }
});

test("landmark filters and plate modal (zoom, next, escape, deep link) work", async () => {
  const { context, page, errors } = await openPage();
  try {
    await page.locator("#landmarks").scrollIntoViewIfNeeded();
    assert.equal(await page.locator("#landmark-count").textContent(), "Showing 18 of 18 plates");

    await page.locator('#landmark-theme-chips button[data-theme-filter="doors"]').click();
    assert.equal(await page.locator(".plate-card:not(.is-hidden)").count(), 3);
    assert.equal(await page.locator("#landmark-count").textContent(), "Showing 3 of 18 plates");
    assert.equal(await page.locator('#landmark-theme-chips button[data-theme-filter="doors"]').getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator('#landmark-theme-chips button[data-theme-filter="all"]').getAttribute("aria-pressed"), "false");

    await page.locator('#landmark-era-chips button[data-era="data"]').click();
    assert.equal(await page.locator(".plate-card").count(), 0);
    assert.equal(await page.locator(".empty-state").textContent(), "No plates match those filters. Try another combination.");
    assert.equal(await page.locator('#landmark-era-chips button[data-era="data"]').getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator('#landmark-era-chips button[data-era="all"]').getAttribute("aria-pressed"), "false");

    await page.locator('#landmark-era-chips button[data-era="all"]').click();
    await page.locator('#landmark-theme-chips button[data-theme-filter="all"]').click();
    assert.equal(await page.locator(".plate-card").count(), 18);

    // Open Otis plate
    await page.locator('.plate-card[data-plate-link="otis-1861"]').click();
    assert.equal(await page.locator("#plate-modal").evaluate((d) => d.open), true);
    assert.equal(await page.locator("#modal-title").textContent(), "Improvement in hoisting apparatus");
    assert.equal(await page.locator("#modal-plate-no").textContent(), "Plate 01 / 18 · US 31,128");
    assert.equal(new URL(page.url()).hash, "#plate-otis-1861");
    assert.match(await page.locator("#modal-links").innerText(), /Open patent record/);

    // Zoom — verify the rendered drawing actually resizes, not just the label/style.
    await page.waitForFunction(() => {
      const img = document.querySelector("#modal-image");
      return img && img.complete && img.naturalWidth > 0;
    });
    const baseBox = await page.locator("#modal-image").boundingBox();
    await page.locator("#zoom-in").click();
    await page.waitForTimeout(280);
    assert.equal(await page.locator("#zoom-reset").textContent(), "125%");
    assert.equal(await page.locator("#modal-image").evaluate((img) => img.style.width), "125%");
    const zoomedBox = await page.locator("#modal-image").boundingBox();
    assert.ok(zoomedBox.width > baseBox.width * 1.2, `drawing must render larger: ${baseBox.width} -> ${zoomedBox.width}`);
    const scrollZoomed = await page.locator("#drawing-scroll").evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    assert.ok(scrollZoomed.sw > scrollZoomed.cw, "zoomed drawing should be horizontally scrollable");

    await page.locator("#zoom-reset").click();
    await page.waitForTimeout(280);
    assert.equal(await page.locator("#zoom-reset").textContent(), "100%");
    assert.equal(await page.locator("#modal-image").evaluate((img) => img.style.width), "100%");
    const resetBox = await page.locator("#modal-image").boundingBox();
    assert.ok(Math.abs(resetBox.width - baseBox.width) < 3, `reset should restore size: ${baseBox.width} vs ${resetBox.width}`);

    // Zoom out also renders smaller, down to the 50% floor; then zoom-in tops out at 300%.
    await page.locator("#zoom-out").click();
    await page.waitForTimeout(280);
    assert.equal(await page.locator("#zoom-reset").textContent(), "75%");
    const smallerBox = await page.locator("#modal-image").boundingBox();
    assert.ok(smallerBox.width < baseBox.width * 0.85, `drawing must render smaller: ${baseBox.width} -> ${smallerBox.width}`);
    await page.locator("#zoom-out").click();
    assert.equal(await page.locator("#zoom-out").isDisabled(), true);
    assert.equal(await page.locator("#zoom-reset").textContent(), "50%");
    await page.locator("#zoom-reset").click();
    await page.waitForTimeout(280);
    for (let i = 0; i < 8; i += 1) await page.locator("#zoom-in").click();
    assert.equal(await page.locator("#zoom-reset").textContent(), "300%");
    assert.equal(await page.locator("#zoom-in").isDisabled(), true);
    await page.waitForFunction(
      (base) => document.querySelector("#modal-image").getBoundingClientRect().width > base * 2.9,
      baseBox.width,
      { timeout: 3000 },
    );
    const hugeBox = await page.locator("#modal-image").boundingBox();
    assert.ok(hugeBox.width > baseBox.width * 2.8, `300% should be ~3x: ${baseBox.width} -> ${hugeBox.width}`);
    await page.locator("#zoom-reset").click();

    // Next / previous update the deep-link hash too (refresh/copy keeps the shown plate).
    await page.locator("#modal-next").click();
    assert.equal(await page.locator("#modal-title").textContent(), "Improvement in electric indicators for elevators");
    assert.equal(new URL(page.url()).hash, "#plate-holmes-1871");
    await page.locator("#modal-prev").click();
    assert.equal(await page.locator("#modal-title").textContent(), "Improvement in hoisting apparatus");
    assert.equal(new URL(page.url()).hash, "#plate-otis-1861");
    assert.equal(await page.locator("#modal-meta").textContent(), "15 Jan 1861 · Elisha G. Otis");
    assert.equal(await page.locator("#zoom-reset").textContent(), "100%");

    // Data-era landmark: all inventors listed, assignee shown, era does not claim it is counted in totals.
    await page.locator("#modal-close").click();
    await page.waitForFunction(() => !document.querySelector("#plate-modal").open);
    await page.locator('.plate-card[data-plate-link="tk-multicar-2014"]').click();
    const details = await page.locator("#modal-details").innerText();
    assert.match(details, /Bruce Powell/);
    assert.match(details, /Gerhard Thumm/);
    assert.match(details, /Curated landmark · data era \(not counted in totals\)/);
    await page.locator("#modal-close").click();
    await page.waitForFunction(() => !document.querySelector("#plate-modal").open);

    await page.locator('.plate-card[data-plate-link="otis-1861"]').click();
    await page.screenshot({ path: join(evidence, "desktop-plate-modal.png") });

    // Close button clears the plate hash and returns focus to the card.
    await page.locator("#modal-close").click();
    await page.waitForFunction(() => !document.querySelector("#plate-modal").open);
    assert.equal(new URL(page.url()).hash, "#landmarks");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-plate-link")), "otis-1861");

    // Escape closes the native dialog too.
    await page.locator('.plate-card[data-plate-link="miles-1887"]').click();
    assert.equal(await page.locator("#modal-title").textContent(), "Elevator");
    assert.equal(await page.locator("#plate-modal").evaluate((d) => d.open), true);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("#plate-modal").open);
    assert.equal(errors.length, 0, `console/page errors: ${errors.join("; ")}`);

    // Deep link opens the plate on a fresh page.
    const deep = await openPage({ url: `${BASE}#plate-inventio-predictive-2021` });
    try {
      assert.equal(await deep.page.locator("#plate-modal").evaluate((d) => d.open), true);
      assert.equal(await deep.page.locator("#modal-title").textContent(), "Lift system with predictive call production");
      assert.equal(deep.errors.length, 0);
    } finally {
      await deep.context.close();
    }
  } finally {
    await context.close();
  }
});

test("mobile layout has no horizontal overflow, sticky story updates, and modal is usable", async () => {
  const { context, page, errors } = await openPage({ viewport: { width: 390, height: 844 }, contextOptions: { deviceScaleFactor: 2 } });
  try {
    const dims = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    assert.equal(dims.sw, dims.cw, "no horizontal overflow on mobile");
    assert.equal(await page.locator(".site-nav").isVisible(), false);
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(evidence, "mobile-hero.png") });

    await centerOn(page, '.chapter[data-chapter="3"]');
    await page.waitForFunction(() => window.__liftAtlas.activeChapterIndex === 3, { timeout: 4000 });
    assert.equal(await page.locator("#story-era-label").textContent(), "2010–2019");
    assert.equal(await page.locator(".story-visual").isVisible(), true);
    await page.screenshot({ path: join(evidence, "mobile-story.png") });

    await page.locator("#explore").scrollIntoViewIfNeeded();
    assert.equal(await page.locator("#explore-chart .area").count(), 5);
    const chartBox = await page.locator("#explore-chart").boundingBox();
    assert.ok(chartBox.width > 300 && chartBox.width <= 390);
    await page.screenshot({ path: join(evidence, "mobile-explorer.png") });

    await page.locator("#landmarks").scrollIntoViewIfNeeded();
    const colCount = await page.evaluate(() => getComputedStyle(document.querySelector("#plate-grid")).gridTemplateColumns.split(" ").length);
    assert.equal(colCount, 1);
    await page.locator(".plate-card").first().click();
    assert.equal(await page.locator("#plate-modal").evaluate((d) => d.open), true);
    assert.equal(await page.locator("#modal-prev").isVisible(), true);
    assert.equal(await page.locator("#modal-next").isVisible(), true);
    await page.screenshot({ path: join(evidence, "mobile-modal.png") });
    await page.locator("#modal-next").click();
    assert.equal(await page.locator("#modal-title").textContent(), "Improvement in electric indicators for elevators");
    assert.equal(new URL(page.url()).hash, "#plate-holmes-1871");
    await page.locator("#modal-close").click();
    await page.waitForFunction(() => !document.querySelector("#plate-modal").open);
    assert.equal(errors.length, 0, `console/page errors: ${errors.join("; ")}`);
  } finally {
    await context.close();
  }
});

test("static browse pages render with the shared design system on desktop and mobile", async () => {
  const desktopPages = [
    ["/decades/1990s/", "Elevator patents in the 1990s — Lift Atlas"],
    ["/themes/control/", "Control & signalling elevator patents, 1976–2024 — Lift Atlas"],
    ["/companies/otis/", "Otis elevator patents, 1976–2024 — Lift Atlas"],
    ["/patents/us-31128/", "US 31,128: Improvement in hoisting apparatus — Lift Atlas"],
  ];
  for (const [path, expectedTitle] of desktopPages) {
    const { context, page, errors } = await openPage({ url: `${BASE}${path.replace(/^\//, "")}`, waitForApp: false });
    try {
      assert.equal(await page.title(), expectedTitle);
      assert.equal(await page.locator("h1").count(), 1);
      assert.equal(await page.locator("h1").isVisible(), true);
      assert.equal(await page.locator("link[rel=canonical]").getAttribute("href"), `https://atlas.vangolift.com${path}`);
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(242, 238, 228)");
      if (path.startsWith("/patents/")) {
        await page.waitForFunction(() => {
          const img = document.querySelector(".patent-figure img");
          return img && img.complete && img.naturalWidth > 0;
        });
        assert.ok((await page.locator(".patent-figure img").getAttribute("alt")).length > 30);
        assert.ok((await page.locator(".patent-figure img").boundingBox()).width > 300);
      } else {
        assert.equal(await page.locator("svg.page-chart").count(), 1);
        assert.ok((await page.locator("svg.page-chart").boundingBox()).width > 500);
      }
      assert.match(await page.locator(".breadcrumbs").innerText(), /atlas/i);
      assert.match(await page.locator("footer .footer-browse").innerText(), /by decade/i);
      assert.equal(await page.evaluate(() => typeof window.__liftAtlas), "undefined");
      assert.equal(errors.length, 0, `console/page errors on ${path}: ${errors.join("; ")}`);
      if (path === "/decades/1990s/") await page.screenshot({ path: join(evidence, "static-desktop-decade.png") });
      if (path === "/patents/us-31128/") await page.screenshot({ path: join(evidence, "static-desktop-patent.png"), fullPage: false });
    } finally {
      await context.close();
    }
  }

  // Hubs all return 200 and list their children.
  const hubContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const hubPage = await hubContext.newPage();
  try {
    for (const [path, selector, min] of [
      ["decades/", ".nav-card", 9],
      ["themes/", ".nav-card", 8],
      ["companies/", ".nav-card", 11],
      ["patents/", ".plate-card", 18],
    ]) {
      const res = await hubPage.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
      assert.equal(res.status(), 200);
      assert.ok((await hubPage.locator(selector).count()) >= min, `${path} should render its cards`);
    }
  } finally {
    await hubContext.close();
  }

  // Mobile pages: no horizontal page overflow; the chart may scroll inside its framed container.
  for (const path of ["/decades/1990s/", "/themes/control/", "/companies/otis/", "/patents/us-31128/"]) {
    const { context, page, errors } = await openPage({ viewport: { width: 390, height: 844 }, url: `${BASE}${path.replace(/^\//, "")}`, waitForApp: false });
    try {
      const dims = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      assert.equal(dims.sw, dims.cw, `mobile horizontal overflow on ${path}`);
      if (!path.startsWith("/patents/")) {
        const chart = await page.locator(".chart-scroll").evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
        assert.ok(chart.sw >= chart.cw, "chart frame should stay scrollable on small screens");
      }
      assert.equal(errors.length, 0, `mobile console/page errors on ${path}: ${errors.join("; ")}`);
      if (path === "/decades/1990s/") await page.screenshot({ path: join(evidence, "static-mobile-decade.png") });
      if (path === "/patents/us-31128/") await page.screenshot({ path: join(evidence, "static-mobile-patent.png") });
    } finally {
      await context.close();
    }
  }
});

test("hero plate stays visible when the data fetch fails", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  try {
    await page.route("**/data/meta.json", (route) => route.fulfill({ status: 500, contentType: "text/plain", body: "boom" }));
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__liftAtlas?.ready === false, { timeout: 6000 });
    assert.equal(await page.locator(".hero").evaluate((el) => el.classList.contains("is-drawn")), true);
    const clip = await page.locator(".hero-drawing").evaluate((el) => getComputedStyle(el).clipPath);
    assert.equal(clip, "none");
    assert.equal(await page.locator(".hero-drawing").evaluate((img) => img.complete && img.naturalWidth > 0), true);
  } finally {
    await context.close();
  }
});

test("reduced-motion users get the full hero plate without the plotter animation", async () => {
  const { context, page, errors } = await openPage({ contextOptions: { reducedMotion: "reduce" } });
  try {
    assert.equal(await page.locator(".hero").evaluate((el) => el.classList.contains("is-drawn")), true);
    const clip = await page.locator(".hero-drawing").evaluate((el) => getComputedStyle(el).clipPath);
    assert.equal(clip, "none");
    assert.equal(await page.locator(".hero-drawing").evaluate((img) => img.complete && img.naturalWidth > 0), true);
    assert.equal(errors.length, 0);
  } finally {
    await context.close();
  }
});
