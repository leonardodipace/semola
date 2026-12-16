// Folds raw/*.json into results.json (raw runs + medians) and summary.md (tables).
// Usage: bun qa/benchmark/summarize.ts
import { cpus, totalmem, release } from "node:os";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PAGES, median, readRaw, type Site } from "./lib.ts";

const lighthouse = readRaw("lighthouse") ?? {};
const cpu = readRaw("cpu") ?? {};
const payload = readRaw("payload") ?? {};
const server = readRaw("server") ?? {};
const build = readRaw("build") ?? {};
const SITES: Site[] = ["old", "new"];

const get = (object: any, path: string) => path.split(".").reduce((value, key) => value?.[key], object);
const medianOf = (runs: any[], page: string, site: Site, path: string) => median(runs.filter((run) => run.page === page && run.site === site).map((run) => get(run, path)));

const LH_FIELDS = ["score", "fcp", "lcp", "tbt", "cls", "si", "tti", "totalByteWeight", "jsTransfer", "jsRequests", "requests", "mainThreadMs", "bootupMs"];
const CPU_FIELDS = ["loadMs", "load.script", "load.task", "load.layout", "load.style", "load.heapAfterGc", "load.nodes", "idle.script", "idle.task", "interaction.script", "interaction.task", "interaction.layout", "interaction.style", "interaction.pageHeight", "interaction.wallMs", "interaction.heap"];
const PAYLOAD_FIELDS = ["js", "css", "html", "font", "image", "fetch", "other", "total"].flatMap((type) => [`load.${type}.transfer`, `load.${type}.decoded`, `load.${type}.requests`]).concat(["scrolled.total.transfer", "scrolled.total.requests", "scrolled.fetch.requests", "inlineCss", "inlineJs"]);

const medians: any = { lighthouse: {}, cpu: {}, payload: {}, server: {} };
for (const page of PAGES) {
  for (const site of SITES) {
    for (const preset of ["mobile", "desktop"]) {
      const runs = lighthouse[preset] ?? [];
      if (!runs.length) continue;
      medians.lighthouse[preset] ??= {};
      medians.lighthouse[preset][page.id] ??= {};
      medians.lighthouse[preset][page.id][site] = Object.fromEntries(LH_FIELDS.map((field) => [field, medianOf(runs, page.id, site, field)]));
    }
    for (const rate of ["rate4", "rate1"]) {
      const runs = cpu[rate] ?? [];
      if (!runs.length) continue;
      medians.cpu[rate] ??= {};
      medians.cpu[rate][page.id] ??= {};
      medians.cpu[rate][page.id][site] = Object.fromEntries(CPU_FIELDS.map((field) => [field, medianOf(runs, page.id, site, field)]));
    }
    if (payload.runs) {
      medians.payload[page.id] ??= {};
      medians.payload[page.id][site] = Object.fromEntries(PAYLOAD_FIELDS.map((field) => [field, medianOf(payload.runs, page.id, site, field)]));
    }
    if (server.ttfb) {
      medians.server[page.id] ??= {};
      medians.server[page.id][site] = {
        ttfbMedian: server.ttfb.find((entry: any) => entry.page === page.id && entry.site === site)?.median,
        ttfbP90: server.ttfb.find((entry: any) => entry.page === page.id && entry.site === site)?.p90,
        rps: server.throughput.find((entry: any) => entry.page === page.id && entry.site === site)?.rps,
        loadP50: server.throughput.find((entry: any) => entry.page === page.id && entry.site === site)?.p50,
        loadP99: server.throughput.find((entry: any) => entry.page === page.id && entry.site === site)?.p99,
      };
    }
  }
}

const machine = {
  cpu: cpus()[0]?.model.trim(),
  logicalCores: cpus().length,
  ramGB: Math.round(totalmem() / 1024 ** 3),
  os: `Windows ${release()}`,
  bun: Bun.version,
  chromium: lighthouse.chromium ?? cpu.chromium ?? payload.chromium,
  lighthouse: lighthouse.lighthouse,
};

const results = { generatedAt: new Date().toISOString(), machine, pages: PAGES, medians, build, raw: { lighthouse, cpu, payload, server } };
writeFileSync(join(import.meta.dir, "results.json"), JSON.stringify(results, null, 2));

// ---- markdown tables ----
type Kind = "ms" | "msDelta" | "bytes" | "count" | "score" | "cls" | "rps" | "mb" | "px";
const fmt = (value: number, kind: Kind) => {
  if (!Number.isFinite(value)) return "n/a";
  if (kind === "msDelta") return `${Math.round(value)} ms`;
  if (kind === "ms") return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${value.toFixed(value < 10 ? 1 : 0)} ms`;
  if (kind === "bytes") return value >= 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(2)} MB` : `${(value / 1024).toFixed(1)} KB`;
  if (kind === "mb") return `${(value / 1e6).toFixed(1)} MB`;
  if (kind === "cls") return value.toFixed(3);
  if (kind === "rps") return `${Math.round(value)} req/s`;
  if (kind === "px") return `${Math.round(value).toLocaleString("en-US")} px`;
  return `${Math.round(value)}`;
};

// Lower is better unless higherIsBetter. Times: "N× faster"; amounts: "−N% (N× less)".
export const change = (oldValue: number, newValue: number, kind: Kind, higherIsBetter = false) => {
  if (!Number.isFinite(oldValue) || !Number.isFinite(newValue)) return "n/a";
  if (kind === "score") {
    const delta = Math.round(newValue - oldValue);
    if (delta === 0) return "same";
    return `${delta > 0 ? "+" : ""}${delta} pts`;
  }
  if (kind === "cls") {
    if (Math.abs(newValue - oldValue) < 0.0005) return "same";
    return newValue < oldValue ? `better (−${(oldValue - newValue).toFixed(3)})` : `**worse** (+${(newValue - oldValue).toFixed(3)})`;
  }
  if (kind === "px") return "";
  // Small blocking-time numbers: a ratio of two near-zero values says little, so show the difference.
  if (kind === "msDelta") {
    const delta = Math.round(newValue - oldValue);
    if (delta === 0) return "same";
    return delta < 0 ? `−${-delta} ms` : `**+${delta} ms (worse)**`;
  }
  if (oldValue === 0 && newValue > 0) return `**+${fmt(newValue, kind)} (old: none)**`;
  if (oldValue === newValue) return "same";
  if (higherIsBetter) {
    const ratio = newValue / oldValue;
    if (ratio >= 1) return `${ratio.toFixed(1)}× more`;
    return `**−${Math.round((1 - ratio) * 100)}% (worse)**`;
  }
  if (newValue === 0) return "−100% (none)";
  const ratio = oldValue / newValue;
  const timeLike = kind === "ms";
  if (ratio >= 1) {
    if (timeLike) return `${ratio.toFixed(1)}× faster`;
    return `−${Math.round((1 - newValue / oldValue) * 100)}% (${ratio.toFixed(1)}× less)`;
  }
  if (timeLike) return `**${(1 / ratio).toFixed(1)}× slower**`;
  return `**+${Math.round((newValue / oldValue - 1) * 100)}% (more)**`;
};

const lines: string[] = [];
const row = (label: string, oldValue: number, newValue: number, kind: Kind, higherIsBetter = false) => {
  lines.push(`| ${label} | ${fmt(oldValue, kind)} | ${fmt(newValue, kind)} | ${change(oldValue, newValue, kind, higherIsBetter)} |`);
};

for (const page of PAGES) {
  lines.push(`### ${page.label} (\`${page.old}\` vs \`${page.new}\`)`, "", "| Metric | Old (Next.js) | New (Astro) | Change |", "| --- | ---: | ---: | --- |");
  const m = medians.lighthouse.mobile?.[page.id];
  if (m) {
    row("Lighthouse mobile performance score", m.old.score, m.new.score, "score");
    row("FCP (mobile)", m.old.fcp, m.new.fcp, "ms");
    row("LCP (mobile)", m.old.lcp, m.new.lcp, "ms");
    row("TBT (mobile)", m.old.tbt, m.new.tbt, "msDelta");
    row("CLS (mobile)", m.old.cls, m.new.cls, "cls");
    row("Speed Index (mobile)", m.old.si, m.new.si, "ms");
    row("Total byte weight (LH)", m.old.totalByteWeight, m.new.totalByteWeight, "bytes");
    row("JS transferred (LH)", m.old.jsTransfer, m.new.jsTransfer, "bytes");
    row("Requests (LH)", m.old.requests, m.new.requests, "count");
  }
  const d = medians.lighthouse.desktop?.[page.id];
  if (d) {
    row("Lighthouse desktop performance score", d.old.score, d.new.score, "score");
    row("LCP (desktop)", d.old.lcp, d.new.lcp, "ms");
    row("TBT (desktop)", d.old.tbt, d.new.tbt, "msDelta");
  }
  const c4 = medians.cpu.rate4?.[page.id];
  if (c4) {
    row("Script time to load, 4× CPU", c4.old["load.script"], c4.new["load.script"], "ms");
    row("Main-thread task time to load, 4× CPU", c4.old["load.task"], c4.new["load.task"], "ms");
    row("Layout + style to load, 4× CPU", c4.old["load.layout"] + c4.old["load.style"], c4.new["load.layout"] + c4.new["load.style"], "ms");
    row("JS heap after load (after GC)", c4.old["load.heapAfterGc"], c4.new["load.heapAfterGc"], "mb");
    row("Script time, scroll + hover, 4× CPU", c4.old["interaction.script"], c4.new["interaction.script"], "ms");
    row("Task time, scroll + hover, 4× CPU", c4.old["interaction.task"], c4.new["interaction.task"], "ms");
    row("Layout + style, scroll + hover, 4× CPU", c4.old["interaction.layout"] + c4.old["interaction.style"], c4.new["interaction.layout"] + c4.new["interaction.style"], "ms");
    row("Page height scrolled", c4.old["interaction.pageHeight"], c4.new["interaction.pageHeight"], "px");
  }
  const c1 = medians.cpu.rate1?.[page.id];
  if (c1) {
    row("Script time to load, unthrottled", c1.old["load.script"], c1.new["load.script"], "ms");
    row("Task time to load, unthrottled", c1.old["load.task"], c1.new["load.task"], "ms");
    row("Task time, scroll + hover, unthrottled", c1.old["interaction.task"], c1.new["interaction.task"], "ms");
  }
  const p = medians.payload[page.id];
  if (p) {
    row("JS transferred (compressed)", p.old["load.js.transfer"], p.new["load.js.transfer"], "bytes");
    row("JS uncompressed", p.old["load.js.decoded"], p.new["load.js.decoded"], "bytes");
    row("CSS files transferred", p.old["load.css.transfer"], p.new["load.css.transfer"], "bytes");
    row("HTML transferred", p.old["load.html.transfer"], p.new["load.html.transfer"], "bytes");
    row("HTML uncompressed (new inlines its CSS)", p.old["load.html.decoded"], p.new["load.html.decoded"], "bytes");
    row("Fonts transferred", p.old["load.font.transfer"], p.new["load.font.transfer"], "bytes");
    row("Total transferred at load", p.old["load.total.transfer"], p.new["load.total.transfer"], "bytes");
    row("Requests at load", p.old["load.total.requests"], p.new["load.total.requests"], "count");
    row("Total transferred after full scroll", p.old["scrolled.total.transfer"], p.new["scrolled.total.transfer"], "bytes");
  }
  const s = medians.server[page.id];
  if (s) {
    row("TTFB median (50 sequential)", s.old.ttfbMedian, s.new.ttfbMedian, "ms");
    row("Throughput (32 concurrent, 10 s)", s.old.rps, s.new.rps, "rps", true);
  }
  lines.push("");
}

if (build.old && build.new) {
  lines.push("### Build and deploy", "", "| Metric | Old (Next.js) | New (Astro) | Change |", "| --- | ---: | ---: | --- |");
  row("Clean production build (wall clock)", build.old.seconds * 1000, build.new.seconds * 1000, "ms");
  row("Build output on disk", build.old.output.bytes, build.new.output.bytes, "bytes");
  row("Files in build output", build.old.output.files, build.new.output.files, "count");
  row("Static assets uploaded", build.old.output.staticAssetsBytes, build.new.output.staticAssetsBytes, "bytes");
  if (build.old.workerUpload) row("Worker script uploaded", build.old.workerUpload.bytes, 0, "bytes");
  row("Direct production dependencies", build.old.deps.direct, build.new.deps.direct, "count");
  row("Transitive production packages (bun.lock)", build.old.deps.transitive, build.new.deps.transitive, "count");
  lines.push("");
}

writeFileSync(join(import.meta.dir, "summary.md"), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
