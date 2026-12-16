// Renders the benchmark charts from results.json as HTML/SVG and screenshots them with
// Playwright at 2x, in dark and light. Output: qa/benchmark/charts/<name>-<theme>.png
// Usage: bun qa/benchmark/charts.ts
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const dir = import.meta.dir;
const outDir = join(dir, "charts");
mkdirSync(outDir, { recursive: true });
const results = JSON.parse(readFileSync(join(dir, "results.json"), "utf8"));
const M = results.medians;
const PAGES = results.pages as { id: string; label: string }[];
const SHORT: Record<string, string> = { home: "Home", docs: "Docs landing", api: "API reference", start: "Getting started" };

type Theme = "dark" | "light";
const THEMES: Record<Theme, Record<string, string>> = {
  dark: { surface: "#191919", plane: "#0b0b0b", ink: "#efefef", ink2: "#9c9c9c", grid: "#303030", axis: "#474747", old: "#e76624", new: "#338ced", good: "#53c556", border: "rgba(255,255,255,0.10)" },
  light: { surface: "#ffffff", plane: "#f9f9f9", ink: "#191919", ink2: "#666666", grid: "#e7e7e7", axis: "#c2c2c2", old: "#f47230", new: "#257de0", good: "#006c10", border: "rgba(11,11,11,0.10)" },
};

type Row = { label: string; old: number; new: number };
type Panel = { title: string; subtitle?: string; rows: Row[]; format: (value: number) => string; max?: number; higherIsBetter?: boolean; points?: boolean; deltaMs?: boolean };

const niceStep = (max: number, target = 4) => {
  const raw = max / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / pow;
  const step = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10;
  return step * pow;
};

const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

// Bar with a 4px rounded data end, square at the baseline.
const bar = (x: number, y: number, width: number, height: number, fill: string) => {
  if (width <= 0) return "";
  const r = Math.min(4, width, height / 2);
  return `<path d="M${x},${y} h${width - r} a${r},${r} 0 0 1 ${r},${r} v${height - 2 * r} a${r},${r} 0 0 1 -${r},${r} h-${width - r} z" fill="${fill}"/>`;
};

const changeText = (row: Row, higherIsBetter = false) => {
  if (!row.old || !row.new) {
    if (row.old && !row.new) return "none in new";
    return "";
  }
  const better = higherIsBetter ? row.new > row.old : row.new < row.old;
  const ratio = higherIsBetter ? row.new / row.old : row.old / row.new;
  if (Math.abs(ratio - 1) < 0.02) return "about the same";
  if (better) return `${ratio.toFixed(1)}× better`;
  return `${(1 / ratio).toFixed(1)}× worse`;
};

const panelSvg = (panel: Panel, t: Record<string, string>, width: number) => {
  const labelW = 132;
  const rightPad = 78;
  const plotW = width - labelW - rightPad;
  const barH = 14;
  const gap = 2;
  const groupH = barH * 2 + gap + 22;
  const top = 8;
  const height = top + panel.rows.length * groupH + 26;
  const dataMax = Math.max(...panel.rows.flatMap((row) => [row.old, row.new]), 1e-9);
  const step = niceStep(panel.max ?? dataMax);
  const axisMax = panel.max ?? Math.ceil(dataMax / step) * step;
  const scale = (value: number) => (value / axisMax) * plotW;
  let svg = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif">`;
  for (let tick = 0; tick <= axisMax + 1e-9; tick += step) {
    const x = labelW + scale(tick);
    svg += `<line x1="${x}" y1="${top - 4}" x2="${x}" y2="${height - 22}" stroke="${tick === 0 ? t.axis : t.grid}" stroke-width="1"/>`;
    svg += `<text x="${x}" y="${height - 6}" fill="${t.ink2}" font-size="11" text-anchor="middle" style="font-variant-numeric: tabular-nums">${esc(panel.format(tick))}</text>`;
  }
  panel.rows.forEach((row, index) => {
    const y = top + index * groupH + 4;
    svg += `<text x="0" y="${y + barH + 2}" fill="${t.ink}" font-size="12.5" font-weight="500">${esc(row.label)}</text>`;
    let change = changeText(row, panel.higherIsBetter);
    if (panel.deltaMs) change = Math.round(row.new - row.old) === 0 ? "same" : `${row.new > row.old ? "+" : "−"}${Math.abs(Math.round(row.new - row.old))} ms${row.new > row.old ? " (worse)" : ""}`;
    if (panel.points) change = row.new === row.old ? "same" : `${row.new > row.old ? "+" : "−"}${Math.abs(Math.round(row.new - row.old))} points`;
    if (change) svg += `<text x="0" y="${y + barH + 17}" fill="${t.ink2}" font-size="11">${esc(change)}</text>`;
    (["old", "new"] as const).forEach((site, i) => {
      const by = y + i * (barH + gap);
      const w = scale(row[site]);
      svg += bar(labelW, by, Math.max(w, row[site] > 0 ? 1.5 : 0), barH, t[site]!);
      svg += `<text x="${labelW + Math.max(w, 0) + 6}" y="${by + barH - 3}" fill="${t.ink}" font-size="11.5" style="font-variant-numeric: tabular-nums">${esc(panel.format(row[site]))}</text>`;
    });
  });
  return `${svg}</svg>`;
};

const page = (theme: Theme, title: string, subtitle: string, panels: Panel[], columns: number, note: string) => {
  const t = THEMES[theme];
  const width = 1200;
  const panelW = Math.floor((width - 64 - (columns - 1) * 40) / columns);
  const legend = `<div class="legend"><span><i style="background:${t.old}"></i>Old site (Next.js 16 + Fumadocs, OpenNext)</span><span><i style="background:${t.new}"></i>New site (Astro 7, static)</span></div>`;
  const body = panels.map((panel) => `<section><h2>${esc(panel.title)}</h2>${panel.subtitle ? `<p class="sub">${esc(panel.subtitle)}</p>` : ""}${panelSvg(panel, t, panelW)}</section>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0}
    body{background:${t.plane};font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:${t.ink}}
    .card{width:${width}px;background:${t.surface};padding:28px 32px 22px;border:1px solid ${t.border}}
    h1{font-size:22px;font-weight:600;letter-spacing:-0.01em}
    .lede{color:${t.ink2};font-size:13.5px;margin-top:6px;line-height:1.45}
    .legend{display:flex;gap:22px;margin:16px 0 18px;font-size:12.5px;color:${t.ink}}
    .legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:7px;vertical-align:-1px}
    .grid{display:grid;grid-template-columns:repeat(${columns},${panelW}px);gap:26px 40px}
    h2{font-size:14px;font-weight:600;margin-bottom:2px}
    .sub{font-size:11.5px;color:${t.ink2};margin-bottom:8px}
    .note{margin-top:18px;font-size:11px;color:${t.ink2};line-height:1.5;border-top:1px solid ${t.grid};padding-top:10px}
  </style></head><body><div class="card" id="chart"><h1>${esc(title)}</h1><p class="lede">${esc(subtitle)}</p>${legend}<div class="grid">${body}</div><p class="note">${esc(note)}</p></div></body></html>`;
};

const rows = (pick: (page: string, site: "old" | "new") => number): Row[] => PAGES.map((p) => ({ label: SHORT[p.id] ?? p.label, old: pick(p.id, "old"), new: pick(p.id, "new") }));
const ms = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(value >= 10000 ? 0 : 1)} s` : `${Math.round(value)} ms`);
const kbAxis = (value: number) => (value >= 1024 ? `${(value / 1024).toFixed(value % 1024 ? 1 : 0)} MB` : `${Math.round(value)} KB`);
const inKb = (pick: (page: string, site: "old" | "new") => number) => (page: string, site: "old" | "new") => pick(page, site) / 1024;
const kb = (value: number) => (value >= 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(1)} MB` : `${Math.round(value / 1024)} KB`);
const int = (value: number) => `${Math.round(value)}`;
const MACHINE = `${results.machine.cpu}, ${results.machine.logicalCores} threads, ${results.machine.ramGB} GB, ${results.machine.os}, Chromium ${results.machine.chromium}`;
const SERVERS = "Both served locally by workerd via wrangler dev (old: opennextjs-cloudflare preview; new: wrangler dev on static assets). Not the Cloudflare edge.";

const lh = (preset: string, field: string) => (page: string, site: "old" | "new") => M.lighthouse[preset][page][site][field];
const cpuPick = (rate: string, field: string) => (page: string, site: "old" | "new") => M.cpu[rate][page][site][field];
const pay = (field: string) => (page: string, site: "old" | "new") => M.payload[page][site][field];
const srv = (field: string) => (page: string, site: "old" | "new") => M.server[page][site][field];

type Chart = { name: string; title: string; subtitle: string; panels: Panel[]; columns: number; note: string };
const charts: Chart[] = [
  {
    name: "lighthouse-score",
    title: "Lighthouse performance score",
    subtitle: "Median of 5 runs per page. Higher is better. Default simulated throttling.",
    columns: 2,
    panels: [
      { title: "Mobile preset", rows: rows(lh("mobile", "score")), format: int, max: 100, higherIsBetter: true, points: true },
      { title: "Desktop preset", rows: rows(lh("desktop", "score")), format: int, max: 100, higherIsBetter: true, points: true },
    ],
    note: `Lighthouse ${results.machine.lighthouse}, performance category only. ${SERVERS} ${MACHINE}.`,
  },
  {
    name: "lcp-tbt",
    title: "Largest Contentful Paint and Total Blocking Time",
    subtitle: "Lighthouse mobile preset, median of 5 runs. Lower is better.",
    columns: 2,
    panels: [
      { title: "LCP", subtitle: "When the main content is painted", rows: rows(lh("mobile", "lcp")), format: ms },
      { title: "TBT", subtitle: "Main thread blocked by long tasks, FCP to TTI", rows: rows(lh("mobile", "tbt")), format: ms, deltaMs: true },
    ],
    note: `Simulated slow 4G and 4× CPU slowdown (Lighthouse defaults). ${SERVERS}`,
  },
  {
    name: "js-bytes",
    title: "JavaScript shipped per page",
    subtitle: "Measured from Chromium network events at load, cache disabled. Lower is better.",
    columns: 2,
    panels: [
      { title: "JS transferred (compressed)", subtitle: "Bytes on the wire, gzip from workerd", rows: rows(inKb(pay("load.js.transfer"))), format: kbAxis },
      { title: "JS uncompressed", subtitle: "What the browser parses and compiles", rows: rows(inKb(pay("load.js.decoded"))), format: kbAxis },
    ],
    note: "External script files only. The old site also inlines React Server Component payloads in the HTML; the new site inlines about 2.5 KB of script. Median of 3 runs.",
  },
  {
    name: "bytes-requests",
    title: "Total page weight and request count",
    subtitle: "Everything loaded until network idle, cache disabled. Lower is better.",
    columns: 2,
    panels: [
      { title: "Total transferred", rows: rows(inKb(pay("load.total.transfer"))), format: kbAxis },
      { title: "Requests", rows: rows(pay("load.total.requests")), format: int },
    ],
    note: "Includes HTML, JS, CSS, fonts, images and the old site's link-prefetch fetches. Compression is workerd's gzip; the Cloudflare edge would serve brotli or zstd and both sites would be smaller. Median of 3 runs.",
  },
  {
    name: "cpu-throttled",
    title: "Main-thread CPU work in Chromium, 4× CPU throttling",
    subtitle: "Chrome DevTools Protocol Performance.getMetrics, median of 5 runs, cold cache, 1366×900 viewport. Lower is better.",
    columns: 2,
    panels: [
      { title: "Script time, page load", subtitle: "JavaScript execution until load + network idle + 1.5 s", rows: rows(cpuPick("rate4", "load.script")), format: ms },
      { title: "All main-thread tasks, page load", subtitle: "Script, parse, style, layout, paint", rows: rows(cpuPick("rate4", "load.task")), format: ms },
      { title: "Script time, scroll + hover", subtitle: "Scroll top to bottom (200 px / 50 ms), hover up to 5 code blocks", rows: rows(cpuPick("rate4", "interaction.script")), format: ms },
      { title: "All main-thread tasks, scroll + hover", subtitle: "Scales with page length: old getting started is 1 screen (900 px), new is 3,188 px", rows: rows(cpuPick("rate4", "interaction.task")), format: ms },
    ],
    note: `${SERVERS} ${MACHINE}.`,
  },
  {
    name: "server",
    title: "Server response: time to first byte and throughput",
    subtitle: "Local workerd via wrangler dev, same machine and client. Not representative of the Cloudflare edge.",
    columns: 2,
    panels: [
      { title: "TTFB, median of 50 sequential requests", subtitle: "Lower is better", rows: rows(srv("ttfbMedian")), format: (value) => `${value.toFixed(1)} ms` },
      { title: "Throughput, 32 concurrent for 10 s", subtitle: "Requests per second, median of 3 trials; higher is better", rows: rows(srv("rps")), format: (value) => `${Math.round(value)}/s`, higherIsBetter: true },
    ],
    note: "Bun fetch client on the same machine, 5 warm-up requests excluded, old/new interleaved. wrangler dev adds a local proxy hop and compresses each response, so absolute numbers are far below production; compare only the ratio.",
  },
  {
    name: "build",
    title: "Build time, output size and dependencies",
    subtitle: "One clean production build each, caches cleared. Lower is better.",
    columns: 3,
    panels: [
      { title: "Clean build, wall clock", subtitle: "One build each", rows: [{ label: "Build", old: results.build.old.seconds, new: results.build.new.seconds }], format: (value) => `${value.toFixed(value % 1 ? 1 : 0)} s` },
      { title: "Deployed to Cloudflare", subtitle: "Static assets + Worker script", rows: [{ label: "Upload", old: (results.build.old.output.staticAssetsBytes + (results.build.old.workerUpload?.bytes ?? 0)) / 1024 / 1024, new: results.build.new.output.bytes / 1024 / 1024 }], format: (value) => `${value.toFixed(value < 10 && value % 1 ? 1 : 0)} MB` },
      { title: "Production packages", subtitle: "Transitive closure from bun.lock", rows: [{ label: "Packages", old: results.build.old.deps.transitive, new: results.build.new.deps.transitive }], format: int },
    ],
    note: `Old upload = 1.7 MB static assets + 29.8 MB Worker bundle (wrangler --dry-run); new = 9.1 MB of static files, 2 MB of them pre-rendered Open Graph images. Old: fumadocs-mdx + opennextjs-cloudflare build (includes next build). New: astro build + Open Graph image rendering, excluding the data-fetch step that calls GitHub and npm. Old build output on disk ${kb(results.build.old.output.bytes)} (${results.build.old.output.files} files) vs new ${kb(results.build.new.output.bytes)} (${results.build.new.output.files} files).`,
  },
];

const browser = await chromium.launch({ channel: "chromium" });
const context = await browser.newContext({ deviceScaleFactor: 2, viewport: { width: 1260, height: 800 } });
const tab = await context.newPage();
const render = async (html: string, file: string) => {
  await tab.setContent(html);
  await tab.locator("#chart").screenshot({ path: join(outDir, file) });
  console.log(`charts/${file}`);
};

for (const theme of ["dark", "light"] as Theme[]) {
  for (const chart of charts) await render(page(theme, chart.title, chart.subtitle, chart.panels, chart.columns, chart.note), `${chart.name}-${theme}.png`);
  const { heroHtml } = await import("./hero.ts");
  await render(heroHtml(theme, THEMES[theme], results), `at-a-glance-${theme}.png`);
}
await browser.close();
