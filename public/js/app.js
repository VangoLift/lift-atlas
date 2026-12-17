import { stackedAreaMarkup, annualTableMarkup, getChartLayout, numberFormat } from "./charts.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const dateFormatter = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const state = {
  meta: null,
  aggregates: null,
  milestones: [],
  themes: [],
  themeMap: new Map(),
  ready: false,
};

const explore = {
  view: "all",
  metric: "count",
  hiddenThemes: new Set(),
  hoverYear: null,
};

let activeChapterIndex = 0;
let storyChartConfig = null;
let exploreChartConfig = null;
let visibleMilestones = [];
let currentPlateIndex = -1;
let plateOpener = null;
let zoomScale = 100;
let landmarkFilter = { theme: "all", era: "all" };

function esc(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatDate(iso) {
  return dateFormatter.format(new Date(`${iso}T00:00:00Z`));
}

function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

function toast(message) {
  const el = $("#toast");
  if (!el) return;
  el.textContent = message;
  el.classList.add("is-visible");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.remove("is-visible"), 2400);
}

function cssColor(color) {
  // Theme colours come from our own metadata file; used in inline custom properties only.
  return /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : "var(--accent)";
}

function themeByKey(key) {
  return state.themeMap.get(key);
}

/* ══════════════════════════════════════════════════════════════════════════
   Data boot
   ══════════════════════════════════════════════════════════════════════════ */

async function loadData() {
  const [meta, aggregates, milestones] = await Promise.all(
    ["./data/meta.json", "./data/aggregates.json", "./data/milestones.json"].map(async (path) => {
      const res = await fetch(path, { cache: "no-store" });
      if (!res.ok) throw new Error(`Failed to load ${path} (${res.status})`);
      return res.json();
    }),
  );
  return { meta, aggregates, milestones };
}

/* ══════════════════════════════════════════════════════════════════════════
   Global stats, header, hero
   ══════════════════════════════════════════════════════════════════════════ */

function populateGlobalStats() {
  const { meta } = state;
  const t = meta.totals;
  const fill = (key, value) => $$(`[data-stat="${key}"]`).forEach((el) => (el.textContent = value));
  fill("patents", numberFormat.format(t.patents));
  fill("landmarks", numberFormat.format(t.landmarks));
  fill("themes", numberFormat.format(meta.themes.length));
  fill("organizations", numberFormat.format(t.organizations));
  fill("countries", numberFormat.format(t.countriesSeen));
  fill("first-year", String(t.firstYear));
  fill("last-year", String(t.lastYear));

  for (const theme of meta.themes) {
    const el = $(`[data-theme-count="${theme.key}"]`);
    if (el) el.textContent = numberFormat.format(t.themes[theme.key] || 0);
  }
}

function setupHero() {
  const hero = $(".hero");
  const img = $(".hero-drawing");
  if (!hero) return;
  const draw = () => requestAnimationFrame(() => hero.classList.add("is-drawn"));
  if (prefersReducedMotion) {
    hero.classList.add("is-drawn");
    return;
  }
  if (img?.complete) {
    setTimeout(draw, 180);
  } else if (img) {
    img.addEventListener("load", () => setTimeout(draw, 120), { once: true });
    setTimeout(draw, 900); // never leave the plate hidden if a network image stalls
  } else {
    draw();
  }
}

function setupNavSpy() {
  const links = $$('.site-nav a[href^="#"]');
  const sections = links.map((a) => $(a.getAttribute("href"))).filter(Boolean);
  if (!("IntersectionObserver" in window) || sections.length === 0) return;
  const setCurrent = (id) => {
    links.forEach((a) => a.classList.toggle("is-current", a.getAttribute("href") === `#${id}`));
  };
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) setCurrent(entry.target.id);
      }
    },
    { rootMargin: "-25% 0px -65% 0px", threshold: 0 },
  );
  sections.forEach((s) => observer.observe(s));
}

/* ══════════════════════════════════════════════════════════════════════════
   Chart tooltip helpers
   ══════════════════════════════════════════════════════════════════════════ */

function ensureGuide(wrap) {
  let guide = $(".chart-guide", wrap);
  if (!guide) {
    guide = document.createElement("span");
    guide.className = "chart-guide";
    guide.hidden = true;
    wrap.appendChild(guide);
  }
  return guide;
}

function showChartTooltip(svg, tooltip, event, cfg, forcedYear = null) {
  if (!cfg) return;
  const wrap = svg.parentElement;
  const rect = svg.getBoundingClientRect();
  const wrapRect = wrap.getBoundingClientRect();
  const vb = svg.viewBox.baseVal;
  const vbW = vb.width || cfg.width;
  const vbH = vb.height || cfg.height;
  const L = getChartLayout(vbW, vbH, cfg.compact);
  const span = Math.max(1, cfg.xEnd - cfg.xStart);
  let year;
  let clientX;
  let clientY;
  if (forcedYear !== null) {
    year = forcedYear;
    const ratio = (year - cfg.xStart) / span;
    const xInVb = L.left + ratio * L.plotW;
    const xInSvg = rect.left + (xInVb / vbW) * rect.width;
    clientX = xInSvg;
    clientY = rect.top + ((L.top + L.plotH * 0.36) / vbH) * rect.height;
  } else {
    const xInVb = ((event.clientX - rect.left) / rect.width) * vbW;
    const ratio = (xInVb - L.left) / L.plotW;
    year = Math.round(cfg.xStart + Math.min(1, Math.max(0, ratio)) * span);
    clientX = event.clientX;
    clientY = event.clientY;
  }
  year = Math.min(cfg.xEnd, Math.max(cfg.xStart, year));
  const row = cfg.years.find((y) => y.year === year);
  if (!row) return;

  const visible = cfg.visible;
  const shownTotal = visible.reduce((sum, key) => sum + (row.themes[key] || 0), 0);
  const rows = visible
    .map((key) => {
      const theme = themeByKey(key);
      const count = row.themes[key] || 0;
      const share = cfg.metric === "share" && row.total > 0 ? `${((count / row.total) * 100).toFixed(1)}%` : null;
      return `<div class="tt-row"><span><i class="tt-dot" style="--c:${cssColor(theme.color)}"></i>${esc(theme.short)}</span><span>${
        share ? `${share} <span style="opacity:.55">·</span> ${numberFormat.format(count)}` : numberFormat.format(count)
      }</span></div>`;
    })
    .join("");
  tooltip.innerHTML = `<span class="tt-year">${year} · ${numberFormat.format(row.total)} US grants</span>${rows}<div class="tt-total"><span>${
    visible.length === state.themes.length ? "Total" : "Shown"
  }</span><span>${numberFormat.format(shownTotal)}</span></div>`;
  tooltip.hidden = false;

  const xPx = clientX - wrapRect.left;
  const yPx = clientY - wrapRect.top;
  const clampedX = Math.min(Math.max(xPx, 106), Math.max(106, wrapRect.width - 106));
  tooltip.style.left = `${clampedX}px`;
  tooltip.style.top = `${Math.max(0, yPx)}px`;
  tooltip.classList.toggle("is-below", yPx < 172);

  const guide = ensureGuide(wrap);
  const ratio = (year - cfg.xStart) / span;
  const xInVb = L.left + ratio * L.plotW;
  guide.hidden = false;
  guide.style.left = `${(xInVb / vbW) * rect.width}px`;
  guide.style.top = `${(rect.top - wrapRect.top) + (L.top / vbH) * rect.height}px`;
  guide.style.height = `${(L.plotH / vbH) * rect.height}px`;
}

function hideChartTooltip(svg) {
  const wrap = svg?.parentElement;
  if (!wrap) return;
  const tooltip = $(".chart-tooltip", wrap);
  if (tooltip) tooltip.hidden = true;
  const guide = $(".chart-guide", wrap);
  if (guide) guide.hidden = true;
}

/* ══════════════════════════════════════════════════════════════════════════
   Story: sticky chart + scrolling chapters
   ══════════════════════════════════════════════════════════════════════════ */

function renderPrologueRail() {
  const rail = $("#prologue-rail");
  if (!rail) return;
  const early = state.milestones.filter((m) => m.year <= 1983);
  rail.innerHTML = early
    .map((m) => {
      const theme = themeByKey(m.theme);
      return `<button class="prologue-item" type="button" data-plate-link="${esc(m.id)}" style="--c:${cssColor(theme?.color || "#e4572e")}">
        <span class="prologue-year">${m.year}</span>
        <span class="prologue-title">${esc(m.title)}</span>
        <span class="prologue-theme">${esc(theme?.short || m.theme)}</span>
      </button>`;
    })
    .join("");
}

function storyChartSize() {
  const frame = $(".story-frame");
  const width = Math.max(260, Math.round((frame?.clientWidth || 480) - 44));
  const compact = true;
  const height = width < 520 ? (window.innerWidth <= 920 ? 155 : 210) : 255;
  return { width, height, compact };
}

function setStoryLegend(highlightKey = null) {
  const legend = $("#story-legend");
  if (!legend) return;
  legend.innerHTML = state.themes
    .map((theme) => {
      const dim = highlightKey && highlightKey !== "all" && highlightKey !== theme.key;
      return `<span style="--c:${cssColor(theme.color)};${dim ? "opacity:.32;" : ""}"><i></i>${esc(theme.short)}</span>`;
    })
    .join("");
}

function activateChapter(index, force = false) {
  const chapters = $$(".chapter");
  const chapter = chapters[index];
  if (!chapter) return;
  if (!force && index === activeChapterIndex && chapter.classList.contains("is-active")) return;
  activeChapterIndex = index;
  chapters.forEach((c, i) => c.classList.toggle("is-active", i === index));

  const era = chapter.dataset.era || "";
  const highlight = chapter.dataset.highlight || "";
  const title = chapter.querySelector("h3")?.textContent || "";
  const kicker = $("#story-kicker");
  const eraLabel = $("#story-era-label");
  const sourceLine = $(".source-line");
  const prologuePanel = $("#story-panel-prologue");
  const dataPanel = $("#story-panel-data");
  if (kicker) kicker.textContent = title;
  if (eraLabel) eraLabel.textContent = era;

  if (index === 0) {
    if (prologuePanel) prologuePanel.hidden = false;
    if (dataPanel) dataPanel.hidden = true;
    setStoryLegend(null);
    if (sourceLine) sourceLine.textContent = "Curated landmark patents · pre-1976 plus the 1983 bridge · not in totals";
    storyChartConfig = null;
    return;
  }

  if (prologuePanel) prologuePanel.hidden = true;
  if (dataPanel) dataPanel.hidden = false;
  if (sourceLine) sourceLine.textContent = "US granted patents · CPC B66B elevators · grant year";

  const [startStr, endStr] = era.split("–");
  const xStart = Number(startStr);
  const xEnd = Number(endStr);
  const years = state.aggregates.years.filter((y) => y.year >= xStart && y.year <= xEnd);
  const total = years.reduce((sum, y) => sum + y.total, 0);
  const avg = years.length ? Math.round(total / years.length) : 0;
  $("#story-big-stat").textContent = numberFormat.format(avg);
  $("#story-total-stat").textContent = numberFormat.format(total);

  const { width, height, compact } = storyChartSize();
  const svg = $("#story-chart");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", width);
  svg.setAttribute("height", height);
  svg.innerHTML = stackedAreaMarkup({
    years: state.aggregates.years,
    themes: state.themes,
    xStart,
    xEnd,
    width,
    height,
    metric: "count",
    visible: state.themes.map((t) => t.key),
    highlight,
    compact,
  });
  const activeTheme = highlight === "all" ? "all themes" : themeByKey(highlight)?.label || "themes";
  svg.setAttribute(
    "aria-label",
    `Stacked area chart of US elevator patents per year, ${era}, highlighting ${activeTheme}. ${total} grants in the period.`,
  );
  setStoryLegend(highlight);
  storyChartConfig = {
    years: state.aggregates.years,
    xStart,
    xEnd,
    width,
    height,
    compact,
    metric: "count",
    visible: state.themes.map((t) => t.key),
  };
}

function setupStory() {
  renderPrologueRail();
  setStoryLegend(null);
  activateChapter(0, true);

  const chapters = $$(".chapter");
  if ("IntersectionObserver" in window && chapters.length > 0) {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting);
        if (visible.length === 0) return;
        visible.sort((a, b) => Number(a.target.dataset.chapter) - Number(b.target.dataset.chapter));
        activateChapter(Number(visible[0].target.dataset.chapter));
      },
      { rootMargin: "-38% 0px -48% 0px", threshold: 0 },
    );
    chapters.forEach((c) => observer.observe(c));
  }

  const storySvg = $("#story-chart");
  const storyTooltip = $("#story-tooltip");
  if (storySvg && storyTooltip) {
    storySvg.addEventListener("pointermove", (event) => showChartTooltip(storySvg, storyTooltip, event, storyChartConfig));
    storySvg.addEventListener("pointerleave", () => hideChartTooltip(storySvg));
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   Explorer
   ══════════════════════════════════════════════════════════════════════════ */

function validDecadeKey(key) {
  return key === "all" || state.aggregates.decades.some((d) => d.key === key);
}

function periodForView(view) {
  if (view === "all") {
    return {
      xStart: state.meta.totals.firstYear,
      xEnd: state.meta.totals.lastYear,
      title: `All years, ${state.meta.totals.firstYear}–${state.meta.totals.lastYear}`,
      phrase: "the full 1976–2024 series",
      decadeKey: null,
      decrement: state.meta.totals.lastYear > 2024 ? 5 : 0,
    };
  }
  const d = state.aggregates.decades.find((item) => item.key === view);
  const xStart = Math.max(d.start, state.meta.totals.firstYear);
  const xEnd = Math.min(d.end, state.meta.totals.lastYear);
  let title = `The ${d.key}`;
  if (xStart !== d.start || xEnd !== d.end) title = `${d.key} · ${xStart}–${xEnd}`;
  if (d.key === "2020s") title = "The 2020s · 2020–2024 (partial)";
  return {
    xStart,
    xEnd,
    title,
    phrase: `${d.key}${xStart !== d.start || xEnd !== d.end ? ` (${xStart}–${xEnd})` : ""}`,
    decadeKey: d.key,
  };
}

function visibleThemeKeys() {
  return state.themes.filter((t) => !explore.hiddenThemes.has(t.key)).map((t) => t.key);
}

function setupExplorerControls() {
  // Decade chips
  const chipRow = $("#decade-chips");
  if (chipRow) {
    chipRow.innerHTML = "";
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "chip";
    allBtn.dataset.decade = "all";
    allBtn.textContent = `All ${state.meta.totals.firstYear}–${state.meta.totals.lastYear}`;
    chipRow.appendChild(allBtn);
    for (const d of state.aggregates.decades) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.dataset.decade = d.key;
      const partial = d.start < state.meta.totals.firstYear || d.end > state.meta.totals.lastYear;
      btn.textContent = partial ? `${d.key}*` : d.key;
      if (partial) btn.title = `${d.key}: ${Math.max(d.start, state.meta.totals.firstYear)}–${Math.min(d.end, state.meta.totals.lastYear)} only`;
      chipRow.appendChild(btn);
    }
  }
  chipRow?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-decade]");
    if (!btn) return;
    const key = btn.dataset.decade;
    if (!validDecadeKey(key)) return;
    explore.view = key;
    if (key === "all") {
      explore.hiddenThemes.clear();
    }
    hideChartTooltip($("#explore-chart"));
    renderExplorer();
    syncExploreUrl();
  });

  // Metric toggle
  $$("[data-metric]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const metric = btn.dataset.metric === "share" ? "share" : "count";
      if (explore.metric === metric) return;
      explore.metric = metric;
      renderExplorer();
      syncExploreUrl();
    });
  });

  // Theme toggles
  const legend = $("#theme-toggles");
  if (legend) {
    legend.innerHTML = "";
    for (const theme of state.themes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.theme = theme.key;
      btn.setAttribute("aria-pressed", "true");
      btn.style.setProperty("--c", cssColor(theme.color));
      btn.innerHTML = `<i class="swatch"></i><span>${esc(theme.short)}</span>`;
      btn.title = theme.description;
      legend.appendChild(btn);
    }
    legend.addEventListener("click", (event) => {
      const btn = event.target.closest("button[data-theme]");
      if (!btn) return;
      const key = btn.dataset.theme;
      if (explore.hiddenThemes.has(key)) {
        explore.hiddenThemes.delete(key);
      } else {
        if (visibleThemeKeys().length <= 1) {
          toast("Keep at least one theme visible.");
          return;
        }
        explore.hiddenThemes.add(key);
      }
      renderExplorer();
      syncExploreUrl();
    });
  }

  // Data table once
  const tableWrap = $("#data-table-wrap");
  if (tableWrap) tableWrap.innerHTML = annualTableMarkup(state.aggregates.years, state.themes);

  // Interactions on the SVG (listeners survive innerHTML redraws)
  const svg = $("#explore-chart");
  const tooltip = $("#explore-tooltip");
  if (svg && tooltip) {
    svg.addEventListener("pointermove", (event) => {
      if (!exploreChartConfig) return;
      // Pointer inside margins still maps to nearest year; good enough for a tooltip.
      showChartTooltip(svg, tooltip, event, exploreChartConfig);
    });
    svg.addEventListener("pointerleave", () => {
      explore.hoverYear = null;
      hideChartTooltip(svg);
    });
    svg.addEventListener("blur", () => {
      explore.hoverYear = null;
      hideChartTooltip(svg);
    });
    svg.addEventListener("keydown", (event) => {
      if (!exploreChartConfig) return;
      const { xStart, xEnd } = exploreChartConfig;
      const keys = ["ArrowLeft", "ArrowRight", "Home", "End", "Escape"];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      if (event.key === "Escape") {
        explore.hoverYear = null;
        hideChartTooltip(svg);
        return;
      }
      let next = explore.hoverYear ?? xStart;
      if (event.key === "ArrowLeft") next -= 1;
      if (event.key === "ArrowRight") next += 1;
      if (event.key === "Home") next = xStart;
      if (event.key === "End") next = xEnd;
      next = Math.min(xEnd, Math.max(xStart, next));
      explore.hoverYear = next;
      showChartTooltip(svg, tooltip, null, exploreChartConfig, next);
    });
  }

  // Copy link
  $("#copy-view")?.addEventListener("click", async () => {
    const url = buildShareUrl();
    try {
      await navigator.clipboard.writeText(url);
      toast("View link copied to clipboard.");
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = url;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
        toast("View link copied to clipboard.");
      } catch {
        toast("Copy failed — select the address bar to share this view.");
      }
    }
  });

  $("#export-poster")?.addEventListener("click", exportPoster);

  // Chapter "Explore this era" presets
  $$("[data-explore-preset]").forEach((link) => {
    link.addEventListener("click", () => {
      const tokens = link.dataset.explorePreset.split(",").map((s) => s.trim());
      const decade = tokens.find((t) => validDecadeKey(t) && t !== "all");
      const themeTokens = tokens.filter((t) => state.themeMap.has(t));
      if (decade) explore.view = decade;
      explore.hiddenThemes.clear();
      if (themeTokens.length > 0) {
        for (const theme of state.themes) {
          if (!themeTokens.includes(theme.key)) explore.hiddenThemes.add(theme.key);
        }
      }
      explore.hoverYear = null;
      renderExplorer();
      syncExploreUrl();
    });
  });
}

function applyInitialExploreState() {
  const params = new URLSearchParams(window.location.search);
  const view = params.get("view");
  if (view && validDecadeKey(view)) explore.view = view;
  if (params.get("metric") === "share") explore.metric = "share";
  const themesParam = params.get("themes");
  if (themesParam) {
    const wanted = new Set(themesParam.split(",").filter((k) => state.themeMap.has(k)));
    if (wanted.size > 0) {
      explore.hiddenThemes = new Set(state.themes.filter((t) => !wanted.has(t.key)).map((t) => t.key));
    }
  }
}

function buildShareUrl() {
  const params = new URLSearchParams();
  if (explore.view !== "all") params.set("view", explore.view);
  if (explore.metric === "share") params.set("metric", "share");
  const visible = visibleThemeKeys();
  if (visible.length < state.themes.length && visible.length > 0) params.set("themes", visible.join(","));
  const query = params.toString();
  return `${window.location.origin}${window.location.pathname}${query ? `?${query}` : ""}#explore`;
}

function syncExploreUrl() {
  const params = new URLSearchParams();
  if (explore.view !== "all") params.set("view", explore.view);
  if (explore.metric === "share") params.set("metric", "share");
  const visible = visibleThemeKeys();
  if (visible.length < state.themes.length && visible.length > 0) params.set("themes", visible.join(","));
  const query = params.toString();
  const next = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash || ""}`;
  window.history.replaceState(null, "", next);
}

function renderExplorer() {
  const period = periodForView(explore.view);
  const visible = visibleThemeKeys();
  const metric = explore.metric;
  const svg = $("#explore-chart");
  if (!svg) return;
  const wrap = svg.parentElement;
  hideChartTooltip(svg);
  explore.hoverYear = null;

  const width = Math.max(280, Math.round(wrap.clientWidth || 720));
  const height = width < 560 ? 300 : 430;
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", width);
  svg.setAttribute("height", height);
  svg.innerHTML = stackedAreaMarkup({
    years: state.aggregates.years,
    themes: state.themes,
    xStart: period.xStart,
    xEnd: period.xEnd,
    width,
    height,
    metric,
    visible,
    highlight: null,
    compact: false,
  });
  svg.setAttribute(
    "aria-label",
    `Stacked area chart of US elevator patents by theme, ${period.title}, ${visible.length} of ${state.themes.length} themes visible, shown as ${
      metric === "count" ? "patent counts" : "shares of each year"
    }. Use left and right arrow keys to inspect years.`,
  );

  // Chips
  $$("#decade-chips button[data-decade]").forEach((btn) => {
    const active = btn.dataset.decade === explore.view;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  $$("[data-metric]").forEach((btn) => {
    const active = btn.dataset.metric === metric;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  $$("#theme-toggles button[data-theme]").forEach((btn) => {
    btn.setAttribute("aria-pressed", explore.hiddenThemes.has(btn.dataset.theme) ? "false" : "true");
  });

  exploreChartConfig = {
    years: state.aggregates.years,
    xStart: period.xStart,
    xEnd: period.xEnd,
    width,
    height,
    compact: false,
    metric,
    visible,
  };

  // Side panel
  const windowRows = state.aggregates.years.filter((y) => y.year >= period.xStart && y.year <= period.xEnd);
  const allTotal = windowRows.reduce((sum, y) => sum + y.total, 0);
  const visibleTotals = Object.fromEntries(visible.map((key) => [key, 0]));
  for (const row of windowRows) for (const key of visible) visibleTotals[key] += row.themes[key] || 0;
  const shownTotal = visible.reduce((sum, key) => sum + visibleTotals[key], 0);
  const avg = windowRows.length ? Math.round(shownTotal / windowRows.length) : 0;
  const topThemeKey = [...visible].sort((a, b) => visibleTotals[b] - visibleTotals[a])[0];

  const sideTitle = $("#side-title");
  if (sideTitle) {
    if (visible.length === state.themes.length) sideTitle.textContent = period.title;
    else if (visible.length === 1) sideTitle.textContent = `${themeByKey(visible[0]).label} · ${period.phrase}`;
    else sideTitle.textContent = `${visible.length} themes · ${period.phrase}`;
  }
  $("#side-total").textContent = numberFormat.format(shownTotal);
  $("#side-avg").textContent = numberFormat.format(avg);

  const insight = $("#side-insight");
  if (insight) {
    if (visible.length === state.themes.length && topThemeKey) {
      const count = visibleTotals[topThemeKey];
      const share = allTotal ? Math.round((count / allTotal) * 100) : 0;
      insight.textContent = `${themeByKey(topThemeKey).label} is the largest theme in ${period.phrase}: ${numberFormat.format(count)} grants, ${share}% of all ${numberFormat.format(allTotal)}.`;
    } else if (topThemeKey) {
      const count = visibleTotals[topThemeKey];
      const shareOfPeriod = allTotal ? ((shownTotal / allTotal) * 100).toFixed(1) : "0";
      const topShare = shownTotal ? Math.round((count / shownTotal) * 100) : 0;
      insight.textContent =
        visible.length === 1
          ? `${themeByKey(topThemeKey).label} accounts for ${allTotal ? ((count / allTotal) * 100).toFixed(1) : 0}% of all ${numberFormat.format(allTotal)} US elevator grants in ${period.phrase} (${numberFormat.format(count)} patents).`
          : `Showing ${visible.length} themes: ${shareOfPeriod}% of all ${numberFormat.format(allTotal)} grants in ${period.phrase}. Largest shown: ${themeByKey(topThemeKey).label} (${topShare}% of ${numberFormat.format(shownTotal)}).`;
    } else {
      insight.textContent = "Select at least one theme to see counts.";
    }
  }

  const leaders = period.decadeKey
    ? state.aggregates.companies.byDecade[period.decadeKey] || []
    : state.aggregates.companies.overall;
  const leadersLabel = $("#side-leaders-label");
  if (leadersLabel) leadersLabel.textContent = period.decadeKey ? `Top assignees · ${period.decadeKey}` : "Top assignees overall";
  const list = $("#side-leaders");
  if (list) {
    const max = leaders[0]?.count || 1;
    list.innerHTML = leaders
      .slice(0, 8)
      .map(
        (item) => `<li>
          <div class="leader-row"><span class="leader-name" title="${esc(item.name)}">${esc(item.name)}</span><span class="leader-val">${numberFormat.format(item.count)}</span></div>
          <div class="leader-bar"><i style="width:${Math.max(3, Math.round((item.count / max) * 100))}%"></i></div>
        </li>`,
      )
      .join("");
  }
}

/* ── Poster export ──────────────────────────────────────────────────────── */

async function exportPoster() {
  const visible = visibleThemeKeys();
  if (visible.length === 0) {
    toast("Select at least one theme before exporting.");
    return;
  }
  try {
    await document.fonts.ready;
  } catch {
    /* fonts may not support ready in older browsers; canvas fallback still works */
  }
  const W = 1600;
  const H = 2000;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  const period = periodForView(explore.view);
  const metric = explore.metric;

  // Paper + fine frame
  ctx.fillStyle = "#f2eee4";
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "rgba(23,21,18,0.42)";
  ctx.lineWidth = 2;
  ctx.strokeRect(54, 54, W - 108, H - 108);
  ctx.strokeStyle = "rgba(23,21,18,0.14)";
  ctx.lineWidth = 1;
  ctx.strokeRect(70, 70, W - 140, H - 140);

  // Header
  ctx.fillStyle = "#171512";
  ctx.font = "500 22px 'IBM Plex Mono', monospace";
  ctx.textBaseline = "alphabetic";
  ctx.letterSpacing = "3px";
  ctx.fillText("LIFT ATLAS", 112, 138);
  ctx.textAlign = "right";
  ctx.fillText("OPEN DATA · US GRANTS 1976–2024", W - 112, 138);
  ctx.textAlign = "left";
  ctx.letterSpacing = "0px";

  // Title
  ctx.font = "600 138px Fraunces, Georgia, serif";
  ctx.fillText("165 years of", 106, 322);
  ctx.fillStyle = "#e4572e";
  ctx.fillText("elevator", 106, 462);
  ctx.fillStyle = "#171512";
  ctx.fillText("patents.", 610, 462);

  // Subtle rule + selected view line
  ctx.strokeStyle = "rgba(23,21,18,0.35)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(112, 526);
  ctx.lineTo(W - 112, 526);
  ctx.stroke();
  ctx.font = "500 26px 'IBM Plex Mono', monospace";
  ctx.fillStyle = "#3f3a32";
  ctx.fillText(`${period.title.toUpperCase()} · ${metric === "count" ? "PATENTS PER YEAR" : "SHARE OF YEAR"}`, 112, 582);

  // Chart
  const windowRows = state.aggregates.years.filter((y) => y.year >= period.xStart && y.year <= period.xEnd);
  const themes = state.themes.filter((t) => visible.includes(t.key));
  const plot = { x: 138, y: 690, w: W - 250, h: 760 };
  let maxTotal = 0;
  let maxShown = 0;
  for (const row of windowRows) {
    maxTotal = Math.max(maxTotal, row.total);
    const shown = themes.reduce((sum, t) => sum + (row.themes[t.key] || 0), 0);
    maxShown = Math.max(maxShown, shown);
  }
  const yMax = metric === "share" ? 100 : Math.ceil((maxShown * 1.06) / 50) * 50;
  const xScale = (year) => plot.x + ((year - period.xStart) / Math.max(1, period.xEnd - period.xStart)) * plot.w;
  const yScale = (val) => plot.y + plot.h - (val / yMax) * plot.h;

  // Grid + y labels
  const yTicks = metric === "share" ? 4 : 4;
  for (let i = 0; i <= yTicks; i += 1) {
    const val = (yMax / yTicks) * i;
    const yy = yScale(val);
    ctx.strokeStyle = i === 0 ? "rgba(23,21,18,0.4)" : "rgba(23,21,18,0.12)";
    ctx.lineWidth = i === 0 ? 2 : 1;
    ctx.setLineDash(i === 0 ? [] : [5, 8]);
    ctx.beginPath();
    ctx.moveTo(plot.x, yy);
    ctx.lineTo(plot.x + plot.w, yy);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#746e63";
    ctx.font = "400 21px 'IBM Plex Mono', monospace";
    ctx.textAlign = "right";
    ctx.fillText(metric === "share" ? `${Math.round(val)}%` : numberFormat.format(Math.round(val)), plot.x - 18, yy + 7);
  }
  ctx.textAlign = "left";

  // Stacked areas
  const base = new Array(windowRows.length).fill(0);
  for (const theme of themes) {
    const top = windowRows.map((row, i) => {
      let add = row.themes[theme.key] || 0;
      if (metric === "share") {
        add = row.total ? (add / row.total) * 100 : 0;
      }
      return base[i] + add;
    });
    ctx.beginPath();
    windowRows.forEach((row, i) => {
      const xx = xScale(row.year);
      const yy = yScale(top[i]);
      if (i === 0) ctx.moveTo(xx, yy);
      else ctx.lineTo(xx, yy);
    });
    for (let i = windowRows.length - 1; i >= 0; i -= 1) {
      ctx.lineTo(xScale(windowRows[i].year), yScale(base[i]));
    }
    ctx.closePath();
    ctx.fillStyle = theme.color;
    ctx.globalAlpha = 0.9;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "#f8f5ee";
    ctx.lineWidth = 1.4;
    ctx.stroke();
    for (let i = 0; i < base.length; i += 1) base[i] = top[i];
  }

  // X labels
  ctx.fillStyle = "#746e63";
  ctx.font = "400 21px 'IBM Plex Mono', monospace";
  ctx.textAlign = "center";
  const span = period.xEnd - period.xStart;
  const step = span <= 5 ? 1 : span <= 12 ? 2 : span <= 24 ? 5 : 10;
  for (let year = Math.ceil(period.xStart / step) * step; year <= period.xEnd; year += step) {
    ctx.fillText(String(year), xScale(year), plot.y + plot.h + 38);
  }
  if (span > 5) {
    ctx.fillText(String(period.xEnd), xScale(period.xEnd), plot.y + plot.h + 38);
  }
  ctx.textAlign = "left";

  // Stats row
  const yearsWithData = windowRows.length;
  const visibleTotal = windowRows.reduce((sum, row) => sum + themes.reduce((s, t) => s + (row.themes[t.key] || 0), 0), 0);
  const avg = yearsWithData ? Math.round(visibleTotal / yearsWithData) : 0;
  const statY = 1570;
  ctx.strokeStyle = "rgba(23,21,18,0.35)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(112, statY - 46);
  ctx.lineTo(W - 112, statY - 46);
  ctx.stroke();
  const stats = [
    ["PATENTS IN VIEW", numberFormat.format(visibleTotal)],
    ["AVERAGE / YEAR", numberFormat.format(avg)],
    ["THEMES SHOWN", `${themes.length} / ${state.themes.length}`],
  ];
  stats.forEach(([label, value], i) => {
    const xx = 112 + i * 452;
    ctx.fillStyle = "#746e63";
    ctx.font = "500 19px 'IBM Plex Mono', monospace";
    ctx.letterSpacing = "2px";
    ctx.fillText(label, xx, statY);
    ctx.letterSpacing = "0px";
    ctx.fillStyle = "#171512";
    ctx.font = "600 74px Fraunces, Georgia, serif";
    ctx.fillText(value, xx, statY + 86);
  });

  // Legend
  let legendX = 112;
  const legendY = 1742;
  for (const theme of themes) {
    ctx.fillStyle = theme.color;
    ctx.fillRect(legendX, legendY - 17, 18, 18);
    ctx.fillStyle = "#3f3a32";
    ctx.font = "400 22px 'IBM Plex Sans', sans-serif";
    ctx.fillText(theme.label, legendX + 30, legendY);
    legendX += ctx.measureText(theme.label).width + 82;
  }

  // Footer
  ctx.strokeStyle = "rgba(23,21,18,0.22)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(112, 1810);
  ctx.lineTo(W - 112, 1810);
  ctx.stroke();
  ctx.fillStyle = "#746e63";
  ctx.font = "400 19px 'IBM Plex Mono', monospace";
  ctx.fillText("Source: USPTO PatentsView final release (to 31 Dec 2024) via Zenodo · CPC B66B 1/00–19/00", 112, 1854);
  ctx.fillText("Aggregates CC BY 4.0 · An independent data project by VangoLift · atlas.vangolift.com", 112, 1890);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Canvas export failed");
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = `lift-atlas-${explore.view}-${metric}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("Poster exported as PNG.");
}

/* ══════════════════════════════════════════════════════════════════════════
   Landmarks gallery + modal
   ══════════════════════════════════════════════════════════════════════════ */

function setupLandmarkFilters() {
  const themeRow = $("#landmark-theme-chips");
  if (themeRow) {
    const counts = new Map();
    for (const m of state.milestones) counts.set(m.theme, (counts.get(m.theme) || 0) + 1);
    themeRow.innerHTML = `<button class="chip is-active" type="button" data-theme-filter="all" aria-pressed="true">All themes <span class="chip-count">${state.milestones.length}</span></button>`;
    for (const theme of state.themes) {
      if (!counts.has(theme.key)) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.dataset.themeFilter = theme.key;
      btn.setAttribute("aria-pressed", "false");
      btn.style.setProperty("--c", cssColor(theme.color));
      btn.innerHTML = `<i class="chip-dot"></i>${esc(theme.label)} <span class="chip-count">${counts.get(theme.key)}</span>`;
      themeRow.appendChild(btn);
    }
    themeRow.addEventListener("click", (event) => {
      const btn = event.target.closest("button[data-theme-filter]");
      if (!btn) return;
      landmarkFilter.theme = btn.dataset.themeFilter;
      themeRow.querySelectorAll(".chip").forEach((c) => {
        c.classList.toggle("is-active", c === btn);
        c.setAttribute("aria-pressed", c === btn ? "true" : "false");
      });
      renderLandmarkCards();
    });
  }
  const eraRow = $("#landmark-era-chips");
  eraRow?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-era]");
    if (!btn) return;
    landmarkFilter.era = btn.dataset.era;
    eraRow.querySelectorAll(".chip").forEach((c) => {
      const active = c === btn;
      c.classList.toggle("is-active", active);
      c.setAttribute("aria-pressed", active ? "true" : "false");
    });
    renderLandmarkCards();
  });
  $$("[data-goto-era]").forEach((link) => {
    link.addEventListener("click", () => {
      const era = link.dataset.gotoEra;
      landmarkFilter.era = era;
      eraRow?.querySelectorAll(".chip").forEach((c) => {
        const active = c.dataset.era === era;
        c.classList.toggle("is-active", active);
        c.setAttribute("aria-pressed", active ? "true" : "false");
      });
      renderLandmarkCards();
    });
  });
}

function renderLandmarkCards() {
  const grid = $("#plate-grid");
  if (!grid) return;
  const total = state.milestones.length;
  const list = state.milestones.filter((m) => {
    const era = m.year < 1976 ? "early" : "data";
    return (landmarkFilter.theme === "all" || m.theme === landmarkFilter.theme) && (landmarkFilter.era === "all" || m.era === landmarkFilter.era || landmarkFilter.era === era);
  });
  visibleMilestones = list;
  const countEl = $("#landmark-count");
  if (countEl) countEl.textContent = `Showing ${list.length} of ${total} plates`;
  if (list.length === 0) {
    grid.innerHTML = `<p class="empty-state">No plates match those filters. Try another combination.</p>`;
    return;
  }
  grid.innerHTML = list.map(renderPlateCard).join("");
}

function renderPlateCard(m, indexAmongVisible) {
  const theme = themeByKey(m.theme);
  const color = cssColor(theme?.color || "#e4572e");
  const plateNo = String(state.milestones.indexOf(m) + 1).padStart(2, "0");
  const assignee = m.assignee && m.assignee !== "—" ? m.assignee : m.inventor;
  return `<a class="plate-card" href="#plate-${esc(m.id)}" data-plate-link="${esc(m.id)}" data-theme="${esc(m.theme)}" data-era="${m.year < 1976 ? "early" : "data"}">
    <div class="plate-card-art">
      <img src="./${esc(m.drawing)}" width="${m.drawingWidth || 1400}" height="${m.drawingHeight || 2000}" loading="lazy" alt="${esc(m.drawingAlt)}" />
      <span class="plate-card-no">Plate ${plateNo}</span>
      <span class="plate-card-theme" style="--c:${color}"><i></i>${esc(theme?.short || m.theme)}</span>
    </div>
    <div class="plate-card-body">
      <div class="plate-card-meta"><span>${esc(formatDate(m.date))}</span><span title="${esc(assignee)}">${esc(assignee)}</span></div>
      <h3>${esc(m.title)}</h3>
      <p>${esc(m.story)}</p>
      <div class="plate-card-foot"><span>${esc(m.number)}</span><span>Open plate →</span></div>
    </div>
  </a>`;
}

function setupPlateModal() {
  const modal = $("#plate-modal");
  if (!modal) return;
  $("#modal-close")?.addEventListener("click", closePlateModal);
  $("#modal-prev")?.addEventListener("click", () => stepPlate(-1));
  $("#modal-next")?.addEventListener("click", () => stepPlate(1));
  modal.addEventListener("click", (event) => {
    if (event.target === modal) closePlateModal();
  });
  modal.addEventListener("close", () => {
    if (window.location.hash.startsWith("#plate-")) {
      history.replaceState(null, "", window.location.pathname + window.location.search + "#landmarks");
    }
    if (plateOpener && document.contains(plateOpener)) plateOpener.focus({ preventScroll: true });
    else document.body.focus?.();
    plateOpener = null;
    currentPlateIndex = -1;
  });

  $("#zoom-in")?.addEventListener("click", () => setZoom(zoomScale + 25));
  $("#zoom-out")?.addEventListener("click", () => setZoom(zoomScale - 25));
  $("#zoom-reset")?.addEventListener("click", () => setZoom(100));

  // Open any [data-plate-link] anywhere on the page (cards, chapter links, prologue rail).
  document.addEventListener("click", (event) => {
    const link = event.target.closest("[data-plate-link]");
    if (!link) return;
    event.preventDefault();
    openPlateModal(link.dataset.plateLink, link);
  });

  window.addEventListener("hashchange", () => {
    const id = plateIdFromHash();
    if (id && id !== state.milestones[currentPlateIndex]?.id) openPlateModal(id, null, false);
  });
}

function plateIdFromHash() {
  const match = window.location.hash.match(/^#plate-(.+)$/);
  if (!match) return null;
  const id = decodeURIComponent(match[1]);
  return state.milestones.some((m) => m.id === id) ? id : null;
}

function setZoom(scale) {
  zoomScale = Math.min(300, Math.max(50, scale));
  const img = $("#modal-image");
  if (img) img.style.width = `${zoomScale}%`;
  const reset = $("#zoom-reset");
  if (reset) reset.textContent = `${zoomScale}%`;
  const zoomOut = $("#zoom-out");
  const zoomIn = $("#zoom-in");
  if (zoomOut) zoomOut.disabled = zoomScale <= 50;
  if (zoomIn) zoomIn.disabled = zoomScale >= 300;
}

function stepPlate(delta) {
  const pool = visibleMilestones.length > 0 ? visibleMilestones : state.milestones;
  if (pool.length === 0) return;
  const currentId = state.milestones[currentPlateIndex]?.id;
  const poolIndex = pool.findIndex((m) => m.id === currentId);
  const nextIndex = ((poolIndex < 0 ? 0 : poolIndex) + delta + pool.length) % pool.length;
  openPlateModal(pool[nextIndex].id, null, true);
}

function openPlateModal(id, opener = null, pushHash = true) {
  const modal = $("#plate-modal");
  const milestone = state.milestones.find((m) => m.id === id);
  if (!modal || !milestone) return;
  if (!modal.open) plateOpener = opener || document.activeElement;
  currentPlateIndex = state.milestones.indexOf(milestone);
  const total = state.milestones.length;
  const theme = themeByKey(milestone.theme);
  const plateNo = String(currentPlateIndex + 1).padStart(2, "0");
  $("#modal-plate-no").textContent = `Plate ${plateNo} / ${String(total).padStart(2, "0")} · ${milestone.number}`;
  const themeTag = $("#modal-theme");
  themeTag.innerHTML = `<i style="--c:${cssColor(theme?.color || "#e4572e")}"></i>${esc(theme?.label || milestone.theme)}`;
  $("#modal-title").textContent = milestone.title;
  const assigneeLabel = milestone.assignee && milestone.assignee !== "—" ? milestone.assignee : "None recorded";
  $("#modal-meta").textContent =
    milestone.assignee && milestone.assignee !== "—"
      ? `${formatDate(milestone.date)} · ${milestone.inventor} · ${milestone.assignee}`
      : `${formatDate(milestone.date)} · ${milestone.inventor}`;
  $("#modal-story").textContent = milestone.story;
  $("#modal-why").textContent = milestone.why;
  const img = $("#modal-image");
  img.src = `./${milestone.drawing}`;
  img.alt = milestone.drawingAlt;
  setZoom(100);
  $("#drawing-scroll").scrollTop = 0;
  $("#drawing-scroll").scrollLeft = 0;

  const details = [
    ["Patent number", milestone.number],
    ["Granted", formatDate(milestone.date)],
    ["Inventor(s)", milestone.inventor],
    ["Assignee / applicant", assigneeLabel],
    ["Theme", theme?.label || milestone.theme],
    ["Era", milestone.year < 1976 ? "Curated landmark · pre-1976 (not counted in totals)" : "Curated landmark · data era (not counted in totals)"],
  ];
  $("#modal-details").innerHTML = details
    .map(([label, value]) => `<div><dt class="readout-label">${esc(label)}</dt><dd>${esc(value)}</dd></div>`)
    .join("");
  const links = [`<a href="${esc(milestone.sourceUrl)}" target="_blank" rel="noopener">Open patent record ↗</a>`];
  for (const extra of milestone.extraSources || []) {
    links.push(`<a href="${esc(extra.url)}" target="_blank" rel="noopener">${esc(extra.label)} ↗</a>`);
  }
  $("#modal-links").innerHTML = links.join("");
  $("#modal-credit").textContent = `Drawing: patent sheet from ${milestone.number} (public-record image via Google Patents). Curated text summarises the patent record and cited sources.`;

  if (!modal.open) modal.showModal();
  if (pushHash) history.replaceState(null, "", `#plate-${milestone.id}`);
}

function closePlateModal() {
  const modal = $("#plate-modal");
  if (!modal?.open) return;
  if (window.location.hash.startsWith("#plate-")) {
    history.replaceState(null, "", window.location.pathname + window.location.search + "#landmarks");
  }
  modal.close();
}

/* ══════════════════════════════════════════════════════════════════════════
   Resize + init
   ══════════════════════════════════════════════════════════════════════════ */

function setupResize() {
  const onResize = debounce(() => {
    if (activeChapterIndex >= 0) activateChapter(activeChapterIndex, true);
    renderExplorer();
  }, 160);
  window.addEventListener("resize", onResize);
}

async function init() {
  // Start the hero plate independently of the data fetch so a failed
  // meta.json request can never leave the first screen blank.
  setupHero();
  try {
    const data = await loadData();
    state.meta = data.meta;
    state.aggregates = data.aggregates;
    state.milestones = data.milestones;
    state.themes = data.meta.themes;
    state.themeMap = new Map(state.themes.map((t) => [t.key, t]));
    populateGlobalStats();
    setupNavSpy();
    setupStory();
    applyInitialExploreState();
    setupExplorerControls();
    renderExplorer();
    setupLandmarkFilters();
    renderLandmarkCards();
    setupPlateModal();
    setupResize();

    // Deep link to a plate.
    const idFromHash = plateIdFromHash();
    if (idFromHash) openPlateModal(idFromHash, null, false);

    state.ready = true;
    window.__liftAtlas = {
      ready: true,
      state,
      explore,
      openPlateModal,
      closePlateModal,
      exportPoster,
      get activeChapterIndex() {
        return activeChapterIndex;
      },
    };
  } catch (error) {
    console.error(error);
    document.body.insertAdjacentHTML(
      "afterbegin",
      `<div class="noscript-note" style="position:static;transform:none;margin:16px;font-family:var(--mono);">The Atlas data could not be loaded. Run a local server (<code>pnpm dev</code>) instead of opening the HTML file directly. ${esc(error.message)}</div>`,
    );
    window.__liftAtlas = { ready: false, error: String(error) };
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
