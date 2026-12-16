// Payload per page from CDP network events, cache disabled, unthrottled. Two snapshots:
// "load" (load event + network idle) and "scrolled" (after scrolling to the bottom, which
// catches lazy loads and Next.js link prefetches). Transfer = encodedDataLength (bytes on
// the wire incl. headers, as compressed by the server); decoded = body bytes after decompression.
// Usage: bun qa/benchmark/payload.ts
import { chromium } from "playwright";
import { PAGES, SITES, readRaw, siteOrder, waitForQuiet, writeRaw } from "./lib.ts";

const RUNS = Number(process.env.RUNS ?? 3);
const VIEWPORT = { width: 1366, height: 900 };

type Entry = { url: string; type: string; mime: string; transfer: number; decoded: number; done: boolean };

const category = (entry: Entry) => {
  if (entry.type === "Script") return "js";
  if (entry.type === "Stylesheet") return "css";
  if (entry.type === "Document") return "html";
  if (entry.type === "Font") return "font";
  if (entry.type === "Image") return "image";
  if (entry.type === "Fetch" || entry.type === "XHR") return "fetch";
  return "other";
};

const snapshot = (entries: Map<string, Entry>) => {
  const totals: Record<string, { transfer: number; decoded: number; requests: number }> = {};
  for (const key of ["js", "css", "html", "font", "image", "fetch", "other", "total"]) totals[key] = { transfer: 0, decoded: 0, requests: 0 };
  for (const entry of entries.values()) {
    for (const key of [category(entry), "total"]) {
      totals[key]!.transfer += entry.transfer;
      totals[key]!.decoded += entry.decoded;
      totals[key]!.requests += 1;
    }
  }
  return totals;
};

const browser = await chromium.launch({ channel: "chromium" });

const measure = async (url: string) => {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const entries = new Map<string, Entry>();
  cdp.on("Network.requestWillBeSent", (event) => {
    if (event.request.url.startsWith("data:")) return;
    entries.set(event.requestId, { url: event.request.url, type: event.type ?? "Other", mime: "", transfer: 0, decoded: 0, done: false });
  });
  cdp.on("Network.responseReceived", (event) => {
    const entry = entries.get(event.requestId);
    if (!entry) return;
    entry.type = event.type;
    entry.mime = event.response.mimeType;
  });
  cdp.on("Network.dataReceived", (event) => {
    const entry = entries.get(event.requestId);
    if (entry) entry.decoded += event.dataLength;
  });
  cdp.on("Network.loadingFinished", (event) => {
    const entry = entries.get(event.requestId);
    if (!entry) return;
    entry.transfer = event.encodedDataLength;
    entry.done = true;
  });
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });

  await page.goto(url, { waitUntil: "load" });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(1000);
  const load = snapshot(entries);
  const inlineCss = await page.evaluate(() => [...document.querySelectorAll("style")].reduce((sum, style) => sum + (style.textContent?.length ?? 0), 0));
  const inlineJs = await page.evaluate(() => [...document.querySelectorAll("script:not([src])")].filter((script) => !["application/ld+json", "application/json"].includes((script as HTMLScriptElement).type)).reduce((sum, script) => sum + (script.textContent?.length ?? 0), 0));
  const loadUrls = [...entries.values()].map((entry) => ({ url: entry.url.replace(/^https?:\/\/[^/]+/, ""), type: entry.type, transfer: entry.transfer, decoded: entry.decoded }));

  for (;;) {
    const atBottom = await page.evaluate(() => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2);
    if (atBottom) break;
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(50);
  }
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(1000);
  const scrolled = snapshot(entries);
  const thirdParty = [...entries.values()].filter((entry) => !entry.url.startsWith(new URL(url).origin) && !entry.url.startsWith("data:")).map((entry) => entry.url);

  await context.close();
  return { load, scrolled, inlineCss, inlineJs, thirdParty, requests: loadUrls };
};

const out = readRaw("payload") ?? {};
const runs: any[] = [];
for (let round = 0; round < RUNS; round++) {
  await waitForQuiet(`payload round ${round + 1}/${RUNS}`);
  for (const page of PAGES) {
    for (const site of siteOrder(round)) {
      const url = `${SITES[site]}${page[site]}`;
      const result = await measure(url);
      runs.push({ round, page: page.id, site, url, ...result });
      const { load } = result;
      console.log(`payload r${round + 1} ${page.id.padEnd(5)} ${site} total ${(load.total!.transfer / 1024).toFixed(1)}KB/${load.total!.requests} req, js ${(load.js!.transfer / 1024).toFixed(1)}KB (${(load.js!.decoded / 1024).toFixed(1)}KB raw) css ${(load.css!.transfer / 1024).toFixed(1)}KB html ${(load.html!.transfer / 1024).toFixed(1)}KB font ${(load.font!.transfer / 1024).toFixed(1)}KB`);
    }
  }
}
out.chromium = browser.version();
out.runs = runs;
writeRaw("payload", out);
await browser.close();
