/**
 * Tiny dependency-free SVG chart helpers for the Lift Atlas.
 * The only chart type used by the site is a stacked area chart by grant year.
 */

export const numberFormat = new Intl.NumberFormat("en-US");

export function niceMax(value) {
  if (value <= 0) return 1;
  const exponent = Math.floor(Math.log10(value));
  const fraction = value / 10 ** exponent;
  let nice;
  if (fraction <= 1) nice = 1;
  else if (fraction <= 2) nice = 2;
  else if (fraction <= 5) nice = 5;
  else nice = 10;
  return nice * 10 ** exponent;
}

export function getChartLayout(width, height, compact = false) {
  const left = compact ? (width < 430 ? 30 : 38) : width < 520 ? 38 : 48;
  const right = compact ? 8 : 12;
  const top = compact ? 10 : 18;
  const bottom = compact ? 24 : 30;
  return { left, right, top, bottom, plotW: Math.max(10, width - left - right), plotH: Math.max(10, height - top - bottom) };
}

function xTicksFor(start, end, target = 6) {
  const span = end - start;
  if (span <= 0) return [start];
  let step = 1;
  for (const candidate of [1, 2, 5, 10, 20]) {
    step = candidate;
    if (span / candidate <= target) break;
  }
  const multiples = [];
  for (let year = Math.ceil(start / step) * step; year <= end; year += step) {
    if (year >= start) multiples.push(year);
  }
  if (span <= 10) {
    return [start, ...multiples.filter((y) => y > start + step * 0.55 && y < end - step * 0.55), end];
  }
  const ticks = multiples.filter((y) => y > start + step * 0.45 && y < end - step * 0.45);
  if (ticks.length === 0) return [start, end];
  if (start - ticks[0] > step) ticks.unshift(start);
  if (end - ticks[ticks.length - 1] > step) ticks.push(end);
  return ticks;
}

/**
 * Plot-specific labels for the active chart window.
 * Returns an array of years and a map of theme counts/shares.
 */
export function windowYears(years, start, end) {
  return years.filter((y) => y.year >= start && y.year <= end);
}

export function stackedAreaMarkup(options) {
  const {
    years,
    themes,
    xStart,
    xEnd,
    width,
    height,
    metric = "count",
    visible = null,
    highlight = null,
    compact = false,
  } = options;

  const visibleSet = visible ? new Set(visible) : new Set(themes.map((t) => t.key));
  const activeThemes = themes.filter((t) => visibleSet.has(t.key));
  const windowData = windowYears(years, xStart, xEnd);
  const L = getChartLayout(width, height, compact);

  if (windowData.length === 0 || activeThemes.length === 0) {
    return `<text x="${width / 2}" y="${height / 2}" text-anchor="middle" style="font-family: var(--mono); fill: var(--muted); font-size: 11px;">${
      activeThemes.length === 0 ? "Select at least one theme" : "No data in this range"
    }</text>`;
  }

  // "Share of year" is always each theme's share of ALL elevator grants in
  // that year. When some themes are hidden, the stack therefore tops out below
  // 100% and honestly shows the missing share.
  const shares = windowData.map((row) => {
    const out = {};
    for (const theme of activeThemes) {
      const raw = row.themes[theme.key] || 0;
      out[theme.key] = metric === "share" ? (row.total ? (raw / row.total) * 100 : 0) : raw;
    }
    return out;
  });

  let yMax;
  if (metric === "share") {
    yMax = 100;
  } else {
    let maxTotal = 0;
    for (let i = 0; i < windowData.length; i += 1) {
      const total = activeThemes.reduce((sum, t) => sum + windowData[i].themes[t.key], 0);
      maxTotal = Math.max(maxTotal, total);
    }
    yMax = niceMax(maxTotal * 1.04);
  }

  const span = Math.max(1, xEnd - xStart);
  const x = (year) => L.left + ((year - xStart) / span) * L.plotW;
  const y = (val) => L.top + L.plotH - (val / yMax) * L.plotH;

  // Cumulative stack per theme over the window.
  const bases = new Array(windowData.length).fill(0);
  const paths = [];
  const drawOrder = [...activeThemes].sort((a, b) => {
    const aActive = highlight && highlight !== "all" && a.key === highlight ? 1 : 0;
    const bActive = highlight && highlight !== "all" && b.key === highlight ? 1 : 0;
    return aActive - bActive;
  });

  for (const theme of drawOrder) {
    const lower = [...bases];
    const upper = bases.map((base, i) => {
      const add = metric === "share" ? shares[i]?.[theme.key] || 0 : windowData[i].themes[theme.key] || 0;
      return base + add;
    });
    for (let i = 0; i < bases.length; i += 1) bases[i] = upper[i];

    const topPoints = windowData.map((row, i) => `${x(row.year).toFixed(2)},${y(upper[i]).toFixed(2)}`);
    const bottomPoints = windowData.map((row, i) => `${x(row.year).toFixed(2)},${y(lower[i]).toFixed(2)}`).reverse();
    const d = `M${topPoints.join(" L")} L${bottomPoints.join(" L")} Z`;
    let opacity = 0.9;
    if (highlight && highlight !== "all" && highlight !== theme.key) opacity = 0.2;
    if (highlight && highlight === theme.key) opacity = 0.97;
    paths.push(
      `<path class="area area-${theme.key}" data-theme="${theme.key}" d="${d}" fill="${theme.color}" fill-opacity="${opacity}" stroke="#f8f5ee" stroke-width="${highlight === theme.key ? 1.1 : 0.55}" />`,
    );
  }

  // Y grid + labels. Pick whole-number steps (e.g. 0/50/100/150/200).
  const leading = yMax / 10 ** Math.floor(Math.log10(yMax));
  const yTickCount = metric === "share" ? 4 : leading === 2 ? 4 : 5;
  const yTicks = [];
  for (let i = 0; i <= yTickCount; i += 1) yTicks.push((yMax / yTickCount) * i);
  const grid = yTicks
    .map((tick) => {
      const yy = y(tick).toFixed(2);
      const label = metric === "share" ? `${Math.round(tick)}%` : numberFormat.format(Math.round(tick));
      return `<line x1="${L.left}" x2="${L.left + L.plotW}" y1="${yy}" y2="${yy}" stroke="rgba(23,21,18,${tick === 0 ? 0.28 : 0.1})" stroke-dasharray="${tick === 0 ? "" : "2 4"}" />
        <text x="${L.left - 8}" y="${yy}" text-anchor="end" dominant-baseline="middle">${label}</text>`;
    })
    .join("");

  // X ticks.
  const xTarget = width < 480 ? 5 : compact ? 5 : 7;
  const xTicks = xTicksFor(xStart, xEnd, xTarget);
  const xAxis = xTicks
    .map((year) => {
      const xx = x(year).toFixed(2);
      return `<line x1="${xx}" x2="${xx}" y1="${L.top + L.plotH}" y2="${L.top + L.plotH + 4}" stroke="rgba(23,21,18,0.45)" />
        <text x="${xx}" y="${height - 6}" text-anchor="middle">${year}</text>`;
    })
    .join("");

  let peakAnnotation = "";
  if (metric === "count" && highlight === "all") {
    const peak = windowData.reduce((best, row) => (row.total > best.total ? row : best), windowData[0]);
    if (peak && peak.total > 0) {
      const px = x(peak.year);
      const py = y(peak.total);
      peakAnnotation = `
        <circle cx="${px.toFixed(2)}" cy="${py.toFixed(2)}" r="3.2" fill="#171512" stroke="#f8f5ee" stroke-width="1.4" />
        <text x="${Math.min(px, L.left + L.plotW - 6).toFixed(2)}" y="${Math.max(L.top + 10, py - 10).toFixed(2)}" text-anchor="end" style="fill: #171512; font-weight: 500;">${peak.year} · ${numberFormat.format(peak.total)}</text>`;
    }
  }

  return `<g class="chart-grid">${grid}</g>
    <g class="chart-areas">${paths.join("")}</g>
    <g class="chart-axis">${xAxis}</g>
    <g class="chart-annotation">${peakAnnotation}</g>`;
}

/**
 * Annual table for accessibility / data download dialog.
 */
export function annualTableMarkup(years, themes) {
  const head = `<thead><tr><th scope="col">Year</th><th scope="col">Total</th>${themes
    .map((t) => `<th scope="col">${t.label}</th>`)
    .join("")}</tr></thead>`;
  const body = years
    .map(
      (row) =>
        `<tr><th scope="row">${row.year}</th><td>${numberFormat.format(row.total)}</td>${themes
          .map((t) => `<td>${numberFormat.format(row.themes[t.key])}</td>`)
          .join("")}</tr>`,
    )
    .join("");
  return `<table>${head}<tbody>${body}</tbody></table>`;
}
