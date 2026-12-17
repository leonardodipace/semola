// Lighthouse (performance only), mobile and desktop presets with default simulated
// throttling. RUNS per page per site (default 5), old/new alternated, never parallel.
// Usage: bun qa/benchmark/lighthouse.ts [mobile|desktop ...]
import lighthouse from "lighthouse";
import desktopConfig from "lighthouse/core/config/desktop-config.js";
import { chromium } from "playwright";
import { PAGES, SITES, cpuMeter, probeMachine, readRaw, siteOrder, waitForQuiet, writeRaw } from "./lib.ts";

const RUNS = Number(process.env.RUNS ?? 5);
const presets = process.argv.slice(2).length ? process.argv.slice(2) : ["mobile", "desktop"];
const port = 9335;

const browser = await chromium.launch({ channel: "chromium", args: [`--remote-debugging-port=${port}`] });
const chromiumVersion = browser.version();

const summarize = (lhr: any) => {
  const audits = lhr.audits;
  const items = (audits["resource-summary"]?.details?.items ?? []) as any[];
  const byType = (type: string) => items.find((item) => item.resourceType === type) ?? { transferSize: 0, requestCount: 0 };
  return {
    score: Math.round((lhr.categories.performance.score ?? 0) * 100),
    fcp: audits["first-contentful-paint"].numericValue,
    lcp: audits["largest-contentful-paint"].numericValue,
    tbt: audits["total-blocking-time"].numericValue,
    cls: audits["cumulative-layout-shift"].numericValue,
    si: audits["speed-index"].numericValue,
    tti: audits["interactive"]?.numericValue ?? null,
    totalByteWeight: audits["total-byte-weight"].numericValue,
    jsTransfer: byType("script").transferSize,
    jsRequests: byType("script").requestCount,
    requests: byType("total").requestCount,
    mainThreadMs: audits["mainthread-work-breakdown"]?.numericValue ?? null,
    bootupMs: audits["bootup-time"]?.numericValue ?? null,
    runWarnings: lhr.runWarnings ?? [],
  };
};

const out = readRaw("lighthouse") ?? {};
out.chromium = chromiumVersion;
out.lighthouse = "13.8.0";

for (const preset of presets) {
  const config = preset === "desktop" ? desktopConfig : undefined;
  const runs: any[] = [];
  for (let round = 0; round < RUNS; round++) {
    await waitForQuiet(`lighthouse ${preset} round ${round + 1}/${RUNS}`);
    for (const page of PAGES) {
      for (const site of siteOrder(round)) {
        const url = `${SITES[site]}${page[site]}`;
        for (let attempt = 0; attempt < 3; attempt++) {
          const meter = cpuMeter();
          const result = await lighthouse(url, { port, output: "json", logLevel: "error", onlyCategories: ["performance"] }, config as any);
          const machineBusy = meter();
          const { foreignRunners } = await probeMachine();
          const run = { preset, round, page: page.id, site, url, attempt, machineBusy, foreignRunners, ...summarize(result!.lhr) };
          if (foreignRunners > 0) {
            console.log(`  discard ${site} ${page.id}: foreign test runner seen, re-running`);
            await waitForQuiet("re-run");
            continue;
          }
          runs.push(run);
          console.log(`${preset} r${round + 1} ${page.id.padEnd(5)} ${site} score ${run.score} LCP ${Math.round(run.lcp)} TBT ${Math.round(run.tbt)} busy ${(machineBusy * 100).toFixed(0)}%`);
          break;
        }
      }
    }
  }
  out[preset] = runs;
  writeRaw("lighthouse", out);
}

await browser.close();
