// Server-side: TTFB over N sequential requests per page (old/new interleaved, after a
// warm-up), then throughput: concurrency C for D seconds per page per site.
// Usage: bun qa/benchmark/server.ts
import { PAGES, SITES, cpuMeter, median, percentile, siteOrder, waitForQuiet, writeRaw, type Site } from "./lib.ts";

const TTFB_REQUESTS = Number(process.env.TTFB_REQUESTS ?? 50);
const WARMUP = 5;
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 32);
const DURATION_MS = Number(process.env.DURATION_MS ?? 10_000);
const TRIALS = Number(process.env.TRIALS ?? 3);
const HEADERS = { "accept-encoding": "gzip, deflate, br, zstd", accept: "text/html" };

const timeToHeaders = async (url: string) => {
  const start = performance.now();
  const response = await fetch(url, { headers: HEADERS, redirect: "manual" });
  const ttfb = performance.now() - start;
  await response.arrayBuffer();
  return { ttfb, total: performance.now() - start, status: response.status };
};

const loadTest = async (url: string) => {
  const deadline = performance.now() + DURATION_MS;
  const latencies: number[] = [];
  let ok = 0;
  let failed = 0;
  const worker = async () => {
    while (performance.now() < deadline) {
      const start = performance.now();
      try {
        const response = await fetch(url, { headers: HEADERS });
        await response.arrayBuffer();
        if (response.ok) ok++;
        else failed++;
      } catch {
        failed++;
      }
      latencies.push(performance.now() - start);
    }
  };
  const meter = cpuMeter();
  const start = performance.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const seconds = (performance.now() - start) / 1000;
  return { ok, failed, seconds, rps: ok / seconds, p50: percentile(latencies, 50), p99: percentile(latencies, 99), machineBusy: meter() };
};

const ttfb: any[] = [];
await waitForQuiet("ttfb");
for (const page of PAGES) {
  for (const site of ["old", "new"] as Site[]) {
    for (let i = 0; i < WARMUP; i++) await timeToHeaders(`${SITES[site]}${page[site]}`);
  }
  const samples: Record<Site, number[]> = { old: [], new: [] };
  for (let i = 0; i < TTFB_REQUESTS; i++) {
    for (const site of siteOrder(i)) {
      const result = await timeToHeaders(`${SITES[site]}${page[site]}`);
      if (result.status !== 200) throw new Error(`${site} ${page.id} returned ${result.status}`);
      samples[site].push(result.ttfb);
    }
  }
  for (const site of ["old", "new"] as Site[]) {
    const entry = { page: page.id, site, median: median(samples[site]), p90: percentile(samples[site], 90), samples: samples[site] };
    ttfb.push(entry);
    console.log(`ttfb ${page.id.padEnd(5)} ${site} median ${entry.median.toFixed(2)}ms p90 ${entry.p90.toFixed(2)}ms`);
  }
}

// TRIALS rounds of every page, site order alternating; the summary takes the median trial.
const trials: any[] = [];
for (let trial = 0; trial < TRIALS; trial++) {
  for (const page of PAGES) {
    await waitForQuiet(`throughput ${page.id} trial ${trial + 1}/${TRIALS}`);
    for (const [index, site] of siteOrder(PAGES.indexOf(page) + trial).entries()) {
      if (index > 0) await Bun.sleep(3000);
      const result = await loadTest(`${SITES[site]}${page[site]}`);
      trials.push({ trial, page: page.id, site, concurrency: CONCURRENCY, durationMs: DURATION_MS, ...result });
      console.log(`rps t${trial + 1} ${page.id.padEnd(5)} ${site} ${result.rps.toFixed(0)} req/s (ok ${result.ok}, failed ${result.failed}) p50 ${result.p50.toFixed(1)}ms p99 ${result.p99.toFixed(1)}ms`);
    }
  }
}

const throughput = PAGES.flatMap((page) =>
  (["old", "new"] as Site[]).map((site) => {
    const runs = trials.filter((entry) => entry.page === page.id && entry.site === site);
    return { page: page.id, site, rps: median(runs.map((entry) => entry.rps)), p50: median(runs.map((entry) => entry.p50)), p99: median(runs.map((entry) => entry.p99)), trials: runs.map((entry) => entry.rps) };
  }),
);

writeRaw("server", { ttfbRequests: TTFB_REQUESTS, warmup: WARMUP, concurrency: CONCURRENCY, durationMs: DURATION_MS, throughputTrials: TRIALS, ttfb, throughput, trials });
