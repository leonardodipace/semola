// The "at a glance" summary image: stat tiles with old -> new and a thin pair of bars on
// a zero baseline, plus an automatic list of metrics where the new site is worse.
const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

type Tile = { label: string; detail: string; old: number; new: number; format: (value: number) => string; word: string; higherIsBetter?: boolean };

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const ms = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`);
const kb = (value: number) => (value >= 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(1)} MB` : `${Math.round(value / 1024)} KB`);

export const worseList = (results: any) => {
  const M = results.medians;
  const pages = results.pages.map((page: any) => page.id);
  const label: Record<string, string> = { home: "home", docs: "docs landing", api: "API reference", start: "getting started" };
  const checks: { name: string; pick: (page: string, site: string) => number; higherIsBetter?: boolean; minDelta?: number }[] = [
    { name: "Lighthouse mobile score", pick: (p, s) => M.lighthouse.mobile[p][s].score, higherIsBetter: true, minDelta: 1 },
    { name: "Lighthouse desktop score", pick: (p, s) => M.lighthouse.desktop[p][s].score, higherIsBetter: true, minDelta: 1 },
    { name: "mobile LCP", pick: (p, s) => M.lighthouse.mobile[p][s].lcp },
    { name: "mobile CLS", pick: (p, s) => M.lighthouse.mobile[p][s].cls, minDelta: 0.01 },
    { name: "mobile TBT", pick: (p, s) => M.lighthouse.mobile[p][s].tbt, minDelta: 10 },
    { name: "font bytes", pick: (p, s) => M.payload[p][s]["load.font.transfer"] },
    { name: "HTML bytes", pick: (p, s) => M.payload[p][s]["load.html.transfer"] },
    { name: "main-thread tasks during scroll + hover (4× CPU)", pick: (p, s) => M.cpu.rate4[p][s]["interaction.task"], minDelta: 20 },
    { name: "script during scroll + hover (4× CPU)", pick: (p, s) => M.cpu.rate4[p][s]["interaction.script"], minDelta: 10 },
    { name: "throughput", pick: (p, s) => M.server[p][s].rps, higherIsBetter: true },
  ];
  const worse: string[] = [];
  for (const check of checks) {
    const where = pages.filter((page: string) => {
      const oldValue = check.pick(page, "old");
      const newValue = check.pick(page, "new");
      if (!Number.isFinite(oldValue) || !Number.isFinite(newValue)) return false;
      const delta = check.higherIsBetter ? oldValue - newValue : newValue - oldValue;
      return delta > (check.minDelta ?? 0) && delta / Math.max(Math.abs(oldValue), 1e-9) > 0.05;
    });
    if (where.length) worse.push(`${check.name} (${where.map((page: string) => label[page]).join(", ")})`);
  }
  return worse;
};

export const heroHtml = (theme: string, t: Record<string, string>, results: any) => {
  const M = results.medians;
  const pages = results.pages.map((page: any) => page.id);
  const avg = (pick: (page: string, site: string) => number) => ({ old: mean(pages.map((p: string) => pick(p, "old"))), new: mean(pages.map((p: string) => pick(p, "new"))) });
  const tiles: Tile[] = [
    { label: "JavaScript per page", word: "less", detail: "compressed, transferred", ...avg((p, s) => M.payload[p][s]["load.js.transfer"]), format: kb },
    { label: "Script execution at load", word: "less", detail: "4× CPU throttling", ...avg((p, s) => M.cpu.rate4[p][s]["load.script"]), format: ms },
    { label: "Page weight", word: "lighter", detail: "total transferred at load", ...avg((p, s) => M.payload[p][s]["load.total.transfer"]), format: kb },
    { label: "Requests per page", word: "fewer", detail: "until network idle", ...avg((p, s) => M.payload[p][s]["load.total.requests"]), format: (value) => `${Math.round(value)}` },
    { label: "Largest Contentful Paint", word: "faster", detail: "Lighthouse mobile", ...avg((p, s) => M.lighthouse.mobile[p][s].lcp), format: ms },
    { label: "JS heap after load", word: "smaller", detail: "after garbage collection", ...avg((p, s) => M.cpu.rate4[p][s]["load.heapAfterGc"]), format: (value) => `${(value / 1e6).toFixed(1)} MB` },
    { label: "Time to first byte", word: "faster", detail: "local workerd, median", ...avg((p, s) => M.server[p][s].ttfbMedian), format: (value) => `${value.toFixed(1)} ms` },
    { label: "Clean production build", word: "faster", detail: "wall clock", old: results.build.old.seconds * 1000, new: results.build.new.seconds * 1000, format: ms },
  ];
  const tileHtml = (tile: Tile) => {
    const max = Math.max(tile.old, tile.new);
    const ratio = tile.higherIsBetter ? tile.new / tile.old : tile.old / tile.new;
    const better = ratio >= 1;
    const factor = better ? `${ratio >= 10 ? Math.round(ratio) : ratio.toFixed(1)}× ${tile.word}` : `${(1 / ratio).toFixed(1)}× worse`;
    const barRow = (site: "old" | "new", name: string) => `<div class="row"><span class="who">${name}</span><span class="track"><span class="fill" style="width:${Math.max((tile[site] / max) * 100, 0.6)}%;background:${t[site]}"></span></span><span class="val">${esc(tile.format(tile[site]))}</span></div>`;
    return `<div class="tile"><div class="label">${esc(tile.label)}</div><div class="detail">${esc(tile.detail)}</div><div class="factor">${esc(factor)}</div>${barRow("old", "Old")}${barRow("new", "New")}</div>`;
  };
  const worse = worseList(results);
  const worseHtml = worse.length ? `<p class="worse"><b>Where the new site is not better:</b> ${esc(worse.join("; "))}.</p>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0}
    body{background:${t.plane};font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:${t.ink}}
    .card{width:1200px;background:${t.surface};padding:30px 32px 22px;border:1px solid ${t.border}}
    h1{font-size:24px;font-weight:600;letter-spacing:-0.01em}
    .lede{color:${t.ink2};font-size:13.5px;margin-top:6px}
    .legend{display:flex;gap:22px;margin:14px 0 18px;font-size:12.5px}
    .legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:7px;vertical-align:-1px}
    .tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}
    .tile{border:1px solid ${t.grid};border-radius:10px;padding:14px 16px 14px}
    .label{font-size:13.5px;font-weight:600}
    .detail{font-size:11.5px;color:${t.ink2};margin-top:1px}
    .factor{font-size:30px;font-weight:600;margin:10px 0 10px;letter-spacing:-0.01em}
    .row{display:grid;grid-template-columns:32px 1fr 70px;align-items:center;gap:8px;margin-top:6px;font-size:11.5px}
    .who{color:${t.ink2}}
    .track{height:8px;position:relative}
    .fill{position:absolute;left:0;top:0;bottom:0;border-radius:0 4px 4px 0}
    .val{text-align:right;font-variant-numeric:tabular-nums}
    .worse{margin-top:16px;font-size:12.5px;line-height:1.5}
    .note{margin-top:12px;font-size:11px;color:${t.ink2};line-height:1.5;border-top:1px solid ${t.grid};padding-top:10px}
  </style></head><body><div class="card" id="chart">
    <h1>The new Semola site at a glance</h1>
    <p class="lede">Mean of the per-page medians across 4 page pairs: home, docs landing, API reference, getting started.</p>
    <div class="legend"><span><i style="background:${t.old}"></i>Old site (Next.js 16 + Fumadocs, OpenNext)</span><span><i style="background:${t.new}"></i>New site (Astro 7, static)</span></div>
    <div class="tiles">${tiles.map(tileHtml).join("")}</div>
    ${worseHtml}
    <p class="note">Local benchmark: both sites on workerd via wrangler dev, ${esc(results.machine.cpu)}, Chromium ${esc(results.machine.chromium)}. Not the Cloudflare edge. Full tables and method in REPORT.md.</p>
  </div></body></html>`;
};
