// Main-thread work in a real Chromium via CDP Performance.getMetrics, at 1x and 4x CPU
// throttling. Per run: fresh context (cold cache), load, settle, then a scripted
// interaction (scroll top to bottom at a steady pace, hover up to 5 code blocks).
// Usage: bun qa/benchmark/cpu.ts
import { chromium, type CDPSession, type Page } from "playwright";
import { PAGES, SITES, cpuMeter, probeMachine, readRaw, siteOrder, waitForQuiet, writeRaw } from "./lib.ts";

const RUNS = Number(process.env.RUNS ?? 5);
const RATES = (process.env.RATES ?? "4,1").split(",").map(Number);
const VIEWPORT = { width: 1366, height: 900 };
const SCROLL_STEP_PX = 200;
const SCROLL_STEP_MS = 50;
const SETTLE_MS = 1500;
const IDLE_MS = 5000;

const browser = await chromium.launch({ channel: "chromium" });

const metrics = async (cdp: CDPSession) => {
  const { metrics: list } = await cdp.send("Performance.getMetrics");
  const get = (name: string) => list.find((metric) => metric.name === name)?.value ?? 0;
  return {
    script: get("ScriptDuration") * 1000,
    task: get("TaskDuration") * 1000,
    layout: get("LayoutDuration") * 1000,
    style: get("RecalcStyleDuration") * 1000,
    heap: get("JSHeapUsedSize"),
    nodes: get("Nodes"),
    layoutCount: get("LayoutCount"),
  };
};

const diff = (after: Awaited<ReturnType<typeof metrics>>, before: Awaited<ReturnType<typeof metrics>>) => ({
  script: after.script - before.script,
  task: after.task - before.task,
  layout: after.layout - before.layout,
  style: after.style - before.style,
  heap: after.heap,
  nodes: after.nodes,
  layoutCount: after.layoutCount - before.layoutCount,
});

const scrollToBottom = async (page: Page) => {
  await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
  let steps = 0;
  for (;;) {
    const atBottom = await page.evaluate(() => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2);
    if (atBottom || steps > 2000) break;
    await page.mouse.wheel(0, SCROLL_STEP_PX);
    await page.waitForTimeout(SCROLL_STEP_MS);
    steps++;
  }
  return steps;
};

// Moves the mouse onto the first 5 visible code blocks directly (no actionability waits,
// so animated pages cannot stretch the window).
const hoverCode = async (page: Page) => {
  const count = await page.evaluate(() => [...document.querySelectorAll("pre")].filter((pre) => pre.getClientRects().length > 0).length);
  const hovers = Math.min(count, 5);
  for (let i = 0; i < hovers; i++) {
    const box = await page.evaluate((index) => {
      const pre = [...document.querySelectorAll("pre")].filter((element) => element.getClientRects().length > 0)[index]!;
      pre.scrollIntoView({ block: "center" });
      const rect = pre.getBoundingClientRect();
      return { x: rect.left + Math.min(rect.width, 400) / 2, y: rect.top + Math.min(rect.height, 200) / 2 };
    }, i);
    await page.mouse.move(box.x, box.y, { steps: 5 });
    await page.waitForTimeout(300);
  }
  return hovers;
};

const measure = async (url: string, rate: number) => {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable", { timeDomain: "timeTicks" });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  const base = await metrics(cdp);

  const t0 = performance.now();
  await page.goto(url, { waitUntil: "load" });
  const loadMs = performance.now() - t0;
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(SETTLE_MS);
  const loaded = await metrics(cdp);
  await cdp.send("HeapProfiler.collectGarbage");
  const heapAfterGc = (await metrics(cdp)).heap;

  // Idle window: main-thread work while the user just reads (animations, timers).
  const beforeIdle = await metrics(cdp);
  await page.waitForTimeout(IDLE_MS);
  const afterIdle = await metrics(cdp);

  const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  const beforeInteraction = await metrics(cdp);
  const i0 = performance.now();
  const scrollSteps = await scrollToBottom(page);
  const hovered = await hoverCode(page);
  const interactionMs = performance.now() - i0;
  await page.waitForTimeout(500);
  const interacted = await metrics(cdp);

  await context.close();
  return {
    loadMs,
    load: { ...diff(loaded, base), heapAfterGc },
    idle: { ...diff(afterIdle, beforeIdle), wallMs: IDLE_MS },
    interaction: { ...diff(interacted, beforeInteraction), wallMs: interactionMs, scrollSteps, hovered, pageHeight },
  };
};

const out = readRaw("cpu") ?? {};
out.chromium = browser.version();
out.method = { viewport: VIEWPORT, scrollStepPx: SCROLL_STEP_PX, scrollStepMs: SCROLL_STEP_MS, settleMs: SETTLE_MS, idleMs: IDLE_MS, hoverBlocks: 5 };

for (const rate of RATES) {
  const runs: any[] = [];
  for (let round = 0; round < RUNS; round++) {
    await waitForQuiet(`cpu ${rate}x round ${round + 1}/${RUNS}`);
    for (const page of PAGES) {
      for (const site of siteOrder(round)) {
        const url = `${SITES[site]}${page[site]}`;
        for (let attempt = 0; attempt < 3; attempt++) {
          const meter = cpuMeter();
          const result = await measure(url, rate);
          const machineBusy = meter();
          const { foreignRunners } = await probeMachine();
          if (foreignRunners > 0) {
            console.log(`  discard ${site} ${page.id}: foreign test runner seen, re-running`);
            await waitForQuiet("re-run");
            continue;
          }
          runs.push({ rate, round, page: page.id, site, url, attempt, machineBusy, ...result });
          out[`rate${rate}`] = runs;
          writeRaw("cpu", out);
          console.log(`${rate}x r${round + 1} ${page.id.padEnd(5)} ${site} load script ${result.load.script.toFixed(0)} task ${result.load.task.toFixed(0)} | scroll script ${result.interaction.script.toFixed(0)} task ${result.interaction.task.toFixed(0)} heap ${(result.load.heapAfterGc / 1e6).toFixed(1)}MB`);
          break;
        }
      }
    }
  }
  out[`rate${rate}`] = runs;
  writeRaw("cpu", out);
}

await browser.close();
