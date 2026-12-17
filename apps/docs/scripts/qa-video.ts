// The QA walkthrough: bun scripts/qa-video.ts
//
// Records one continuous 1920x1080 Playwright session against the built site,
// with a caption bar and a title card per chapter, then encodes
// qa/semola-e2e-qa.mp4 (H.264, chapters embedded) and writes
// qa/semola-e2e-qa.chapters.txt. Run `bun run build` and `bun run qa` first:
// the Lighthouse chapter and the closing scorecard read qa/report.json.
import lighthouse from "lighthouse";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { chromium, type Page } from "playwright";
import { serve } from "./serve.js";

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
const out = join(root, "qa");
const tmp = join(out, "tmp", "video");
const ffmpeg = join(root, "node_modules/ffmpeg-static/ffmpeg.exe");
const ffmpegBin = existsSync(ffmpeg) ? ffmpeg : join(root, "node_modules/ffmpeg-static/ffmpeg");
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });

const PORT = 4466;
const DEBUG_PORT = 9366;
const base = `http://localhost:${PORT}`;
const server = serve(PORT);
const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
const critiques = existsSync(join(out, "scores.json")) ? JSON.parse(readFileSync(join(out, "scores.json"), "utf8")) : null;

// ------------------------------------------------------------------ Lighthouse reports, made before recording
const browserForLh = await chromium.launch({ args: [`--remote-debugging-port=${DEBUG_PORT}`] });
const lhPages = ["/", "/modules/api"];
for (const [index, path] of lhPages.entries()) {
  const result = await lighthouse(`${base}${path}`, {
    port: DEBUG_PORT,
    output: "html",
    logLevel: "error",
    onlyCategories: ["performance", "accessibility", "best-practices", "seo"],
  });
  writeFileSync(join(tmp, `lighthouse-${index}.html`), result!.report as string);
}
await browserForLh.close();

// ------------------------------------------------------------------ recording helpers
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  recordVideo: { dir: tmp, size: { width: 1920, height: 1080 } },
  colorScheme: "dark",
});
await context.addInitScript(() => localStorage.setItem("theme", "dark"));
const page = await context.newPage();

// Title cards, the phone frame and the scorecard are served from the site's own origin, so they use the
// site's fonts and the phone frame shares its localStorage.
const fontFile = (prefix: string) => readdirSync(join(dist, "_astro")).find((name) => name.startsWith(prefix) && name.endsWith(".woff2"));
const FONTS = `@font-face{font-family:Inter;src:url(/_astro/${fontFile("inter")}) format("woff2");font-weight:100 900}
  @font-face{font-family:"JetBrains Mono";src:url(/_astro/${fontFile("jetbrains-mono")}) format("woff2");font-weight:100 900}`;
const scenes = new Map<string, string>();
await context.route(`${base}/__qa/**`, (route) =>
  route.fulfill({ contentType: "text/html; charset=utf-8", body: scenes.get(new URL(route.request().url()).pathname) ?? "" }),
);
let sceneCount = 0;
const show = async (html: string) => {
  const path = `/__qa/${++sceneCount}`;
  scenes.set(path, html.replace("<style>", `<style>${FONTS}`));
  await page.goto(`${base}${path}`, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
};
const started = Date.now();
const chapters: { title: string; at: number }[] = [];
const wait = (ms: number) => page.waitForTimeout(ms);

const CAPTION_CSS = `
  #qa-caption{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483647;max-width:1500px;
    padding:12px 22px;border-radius:12px;background:rgba(10,10,9,.86);color:#f3f0ea;font:500 22px/1.35 Inter,system-ui,sans-serif;
    letter-spacing:-.01em;box-shadow:0 8px 30px rgba(0,0,0,.35);border:1px solid rgba(255,255,255,.12);pointer-events:none;text-align:center}
  #qa-caption b{color:#ecc85c;font-weight:600}
  #qa-chapter{position:fixed;left:24px;top:84px;z-index:2147483647;padding:6px 12px;border-radius:8px;background:rgba(10,10,9,.78);
    color:#ecc85c;font:500 15px/1.2 "JetBrains Mono",ui-monospace,monospace;pointer-events:none;border:1px solid rgba(236,200,92,.35)}`;

let currentChapter = "";
const caption = async (text: string, attempt = 0): Promise<void> => {
  await page.waitForLoadState("load");
  try {
    await drawCaption(text);
  } catch (error) {
    // A click that navigates can land between the load check and the evaluate.
    if (attempt > 3) throw error;
    await wait(300);
    return caption(text, attempt + 1);
  }
};
const drawCaption = async (text: string) => {
  await page.evaluate(
    ({ text, chapter, css }) => {
      if (!document.getElementById("qa-style")) {
        const style = document.createElement("style");
        style.id = "qa-style";
        style.textContent = css;
        document.documentElement.append(style);
      }
      let bar = document.getElementById("qa-caption");
      if (!bar) {
        bar = document.createElement("div");
        bar.id = "qa-caption";
        document.documentElement.append(bar);
      }
      bar.innerHTML = text;
      let tag = document.getElementById("qa-chapter");
      if (!tag) {
        tag = document.createElement("div");
        tag.id = "qa-chapter";
        document.documentElement.append(tag);
      }
      tag.textContent = chapter;
    },
    { text, chapter: currentChapter, css: CAPTION_CSS },
  );
};

const card = async (title: string, subtitle: string, ms = 2600) => {
  await show(`<!doctype html><html><head><style>
    html,body{margin:0;height:100%;background:#0e0e0d;color:#f3f0ea;font-family:Inter,system-ui,sans-serif}
    body{display:grid;place-items:center;background:radial-gradient(900px 500px at 50% 0%,rgba(236,200,92,.14),transparent 70%),#0e0e0d}
    .wrap{text-align:center;max-width:1300px;padding:0 60px}
    .n{font:500 20px "JetBrains Mono",ui-monospace,monospace;color:#ecc85c;letter-spacing:.08em;margin-bottom:22px}
    h1{font-size:76px;line-height:1.04;letter-spacing:-.035em;margin:0 0 22px;font-weight:650}
    p{font-size:28px;color:#a8a297;margin:0;line-height:1.4}
    img{width:120px;height:120px;margin-bottom:12px}
  </style></head><body><div class="wrap">${title.startsWith("<") ? "" : `<div class="n">semo.la · QA walkthrough</div>`}<h1>${title}</h1><p>${subtitle}</p></div></body></html>`);
  await wait(ms);
};

const chapter = async (title: string, subtitle: string) => {
  currentChapter = title;
  chapters.push({ title, at: (Date.now() - started) / 1000 });
  await card(title, subtitle);
};

const visit = async (path: string, text: string) => {
  await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
  await page.evaluate(() => document.querySelectorAll("[data-reveal]").forEach((element) => element.classList.add("is-visible")));
  await caption(text);
};

// Smooth scroll to the bottom over `ms`, then back to the top.
const scrollPage = async (ms: number) => {
  await page.evaluate(async (duration) => {
    const height = document.documentElement.scrollHeight - innerHeight;
    if (height <= 0) {
      await new Promise((resolve) => setTimeout(resolve, duration));
      return;
    }
    const start = performance.now();
    await new Promise<void>((resolve) => {
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / duration);
        const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
        window.scrollTo(0, height * eased);
        if (t < 1) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
  }, ms);
  await wait(400);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior }));
};

const scrollTo = async (selector: string) => {
  await page.locator(selector).first().scrollIntoViewIfNeeded();
  await page.evaluate((sel) => {
    const element = document.querySelector(sel);
    if (element) window.scrollTo({ top: element.getBoundingClientRect().top + scrollY - 90, behavior: "smooth" });
  }, selector);
  await wait(900);
};

const builtPages = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "_astro" || name === "og" ? [] : builtPages(path);
    if (!name.endsWith(".html")) return [];
    const route = `/${relative(dist, path).replace(/\\/g, "/").replace(/\.html$/, "").replace(/^index$/, "")}`;
    return route === "/404" ? [] : [route];
  });

// ------------------------------------------------------------------ the walkthrough
await card(
  `<img src="data:image/png;base64,${readFileSync(join(root, "..", "..", "logo.png")).toString("base64")}" alt=""><br>semo.la, end to end`,
  `QA walkthrough of the production build · ${new Date().toISOString().slice(0, 10)}`,
  3200,
);

await chapter("1 · Lighthouse", "Mobile, simulated slow 4G and a 4× slower CPU");
for (const [index, path] of lhPages.entries()) {
  await page.goto(`file:///${join(tmp, `lighthouse-${index}.html`).replace(/\\/g, "/")}`, { waitUntil: "load" });
  await wait(1200);
  const lh = (report.lighthouse ?? {})[path];
  await caption(
    `Lighthouse on <b>${path}</b>: Performance, Accessibility, Best Practices and SEO${lh ? ` · LCP ${Math.round(lh.lcp)} ms · CLS ${lh.cls} · TBT ${Math.round(lh.tbt)} ms` : ""}`,
  );
  await wait(3200);
  await page.mouse.wheel(0, 700);
  await wait(1800);
}

await chapter("2 · The funnel", "Home → install → quickstart → reference");
await visit("/", "The home page: the claim, the install command and the first code, above the fold");
await wait(2500);
await page.locator("[data-install] [data-copy]").first().click();
await caption("Copying the install command fires <b>Install Copied</b> and shows a confirmation");
await wait(1800);
await page.locator(".hero [role=tab]").nth(1).click().catch(() => {});
await caption("The hero tabs: the typed client, the OpenAPI output and the test, all from one route definition");
await wait(1800);
await page.locator(".hero [role=tab]").nth(2).click().catch(() => {});
await wait(1400);
await scrollTo("#types");
await caption("A real TypeScript error, produced by the language service at build time");
await wait(2600);
await scrollTo("#durability");
await caption("Real output from killing a workflow process mid-run and resuming it in another");
await wait(2600);
await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior }));
await Promise.all([page.waitForURL("**/docs/getting-started"), page.locator('a.btn-primary[href="/docs/getting-started"]:visible').first().click()]);
await page.waitForLoadState("networkidle");
await caption("Get started: <b>Quickstart Reached</b>. Every step is a compiled, tested file");
await scrollPage(7000);
const nextHref = await page.locator('a[data-event="Next From Quickstart"]').first().getAttribute("href");
await Promise.all([page.waitForURL(`**${nextHref}`), page.locator('a[data-event="Next From Quickstart"]').first().click()]);
await page.waitForLoadState("networkidle");
await caption("Into the reference: <b>Docs Entered</b>, once per session");
await wait(2400);

await chapter("3 · Every page", "Each page scrolled top to bottom, dark theme, 1920 × 1080");
const pages = builtPages(dist).sort((a, b) => {
  const order = (path: string) => (path === "/" ? 0 : path.startsWith("/modules") ? 1 : path.startsWith("/docs") ? 3 : 2);
  return order(a) - order(b) || a.localeCompare(b);
});
for (const path of pages) {
  const isReference = path.startsWith("/docs/") && path !== "/docs/getting-started";
  await visit(path, `<b>${path}</b>`);
  await scrollPage(isReference ? 2600 : path === "/changelog" ? 5000 : 5200);
}

await chapter("4 · Themes", "System preference by default, a toggle that persists");
await visit("/modules/workflow", "Dark is the designed-first theme");
await wait(1800);
await page.locator(".nav [data-theme-toggle]").first().click();
await caption("Light has its own palette, not an inversion");
await wait(2200);
await scrollPage(4000);
await page.reload({ waitUntil: "networkidle" });
await caption("The choice survives a reload, with no flash of the wrong theme");
await wait(2000);
await page.locator(".nav [data-theme-toggle]").first().click();
await wait(1000);

await chapter("5 · Keyboard and search", "Skip link, visible focus, ⌘K or Ctrl K, arrows and Enter");
await visit("/", "Tab: the first stop is the skip link");
await page.keyboard.press("Tab");
await wait(1600);
for (let i = 0; i < 5; i++) {
  await page.keyboard.press("Tab");
  await wait(450);
}
await caption("Every control shows a focus ring");
await wait(1200);
await page.keyboard.press("Control+k");
await caption("Ctrl K (⌘K on a Mac) or / opens search");
await wait(900);
for (const char of "workflow compensate") {
  await page.keyboard.type(char);
  await wait(70);
}
await caption("Results from every page and every reference heading, ranked as you type");
await wait(1400);
await page.keyboard.press("ArrowDown");
await wait(500);
await page.keyboard.press("ArrowDown");
await wait(700);
const before = page.url();
await page.keyboard.press("Enter");
await page.waitForURL((url) => url.href !== before);
await page.waitForLoadState("networkidle");
await caption("Enter goes straight to the section");
await wait(2200);
await page.keyboard.press("Control+k");
await page.keyboard.type("kubernetes");
await caption("No results is tracked as <b>Search No Results</b>, to find gaps in the docs");
await wait(2000);
await page.keyboard.press("Escape");
await caption("Escape closes it and returns focus");
await wait(1400);

await chapter("6 · Mobile", "390 × 844, both themes");
const phone = async (path: string, theme: "dark" | "light", text: string, scroll = true) => {
  await show(`<!doctype html><html><head><style>
    html,body{margin:0;height:100%;background:#0e0e0d}
    body{display:grid;place-items:center}
    .device{width:390px;height:844px;border-radius:46px;padding:14px;background:#1d1c1a;box-shadow:0 0 0 2px #2c2a27,0 40px 80px rgba(0,0,0,.5)}
    iframe{width:390px;height:844px;border:0;border-radius:34px;background:#fff;display:block;transform-origin:0 0}
    .device{transform:scale(1.12)}
  </style></head><body><div class="device"><iframe id="f" title="Phone" src="about:blank"></iframe></div></body></html>`);
  await page.evaluate(
    ({ url, value }) => {
      localStorage.setItem("theme", value);
      (document.getElementById("f") as HTMLIFrameElement).src = url;
    },
    { url: `${base}${path}`, value: theme },
  );
  await page.frameLocator("#f").locator("footer.footer").waitFor({ state: "attached" });
  await wait(1200);
  await caption(text);
  if (scroll) {
    await page.evaluate(async () => {
      const win = (document.getElementById("f") as HTMLIFrameElement).contentWindow!;
      win.document.querySelectorAll("[data-reveal]").forEach((element) => element.classList.add("is-visible"));
      const height = win.document.documentElement.scrollHeight - win.innerHeight;
      const start = performance.now();
      await new Promise<void>((resolve) => {
        const step = (now: number) => {
          const t = Math.min(1, (now - start) / 6000);
          win.scrollTo(0, height * t);
          if (t < 1) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      });
    });
  }
  await wait(600);
};
await phone("/", "dark", "Home on a phone, dark");
await phone("/modules/queue", "light", "A module page on a phone, light");
await phone("/docs/getting-started", "dark", "The quickstart on a phone");
await phone("/", "dark", "The menu opens as a sheet", false);
await page.frameLocator("#f").locator("[data-menu-open]").click();
await wait(2200);

await chapter("7 · Reduced motion", "prefers-reduced-motion: reduce");
await page.emulateMedia({ reducedMotion: "reduce" });
await page.goto(`${base}/why`, { waitUntil: "domcontentloaded" });
await caption("With reduced motion on, content is visible at once: no fades, no smooth scrolling");
await wait(1500);
await page.mouse.wheel(0, 1400);
await wait(1500);
await page.mouse.wheel(0, 1400);
await wait(1500);
await page.emulateMedia({ reducedMotion: "no-preference" });

await chapter("8 · Not found", "A path that does not exist");
await page.goto(`${base}/docs/queues`, { waitUntil: "networkidle" });
await caption("/docs/queues does not exist. The 404 suggests the closest real pages, and fires <b>404</b> with the path");
await wait(3600);

// ------------------------------------------------------------------ scorecard
currentChapter = "9 · Scorecard";
chapters.push({ title: "9 · Scorecard", at: (Date.now() - started) / 1000 });
type LighthouseResult = { performance: number; accessibility: number; bestPractices: number; seo: number; lcp: number; cls: number };
const lighthouseScores: Record<string, LighthouseResult> = report.lighthouse ?? {};
const lhRows = Object.entries(lighthouseScores)
  .map(
    ([path, value]) =>
      `<tr><td>${path}</td><td>${Math.round(value.performance * 100)}</td><td>${Math.round(value.accessibility * 100)}</td><td>${Math.round(value.bestPractices * 100)}</td><td>${Math.round(value.seo * 100)}</td><td>${Math.round(value.lcp)} ms</td><td>${value.cls}</td></tr>`,
  )
  .join("");
type BrowserResult = { violations: unknown[]; errors: unknown[]; cls: number };
const browserResults: BrowserResult[] = report.browser?.results ?? [];
const axeCount = browserResults.reduce((sum, item) => sum + item.violations.length, 0);
const consoleCount = browserResults.reduce((sum, item) => sum + item.errors.length, 0);
const maxCls = Math.max(0, ...browserResults.map((item) => item.cls));
const checks = [
  ["Pages validated (html-validate)", `${report.html?.files ?? "?"} · ${report.html?.errors?.length ?? "?"} errors`],
  ["Links checked", `${report.links?.internal ?? "?"} internal, ${report.links?.external ?? "?"} external · ${report.links?.broken?.length ?? "?"} broken`],
  ["axe, WCAG 2.2 AA, both themes", `${browserResults.length} page loads · ${axeCount} violations`],
  ["Console errors", String(consoleCount)],
  ["Layout shift while scrolling", maxCls === 0 ? "0 on every page" : `max ${maxCls}`],
  ["Overflow at 375px", `${report.browser?.overflow?.length ?? "?"} pages`],
  ["Keyboard and reduced motion", `${report.interaction?.problems?.length ?? "?"} problems`],
  ["Home page JavaScript", `${((report.budget?.homeJsGzip ?? 0) / 1024).toFixed(1)} KB gzipped`],
  ["Spelling", `${report.spelling?.length ?? "?"} unknown words`],
];
const scoreRows = critiques
  ? Object.entries(critiques.scores as Record<string, number>)
      .map(([name, value]) => `<div class="s"><span>${name}</span><b>${value}</b></div>`)
      .join("")
  : "";
await show(`<!doctype html><html><head><style>
  html,body{margin:0;background:#0e0e0d;color:#f3f0ea;font-family:Inter,system-ui,sans-serif}
  body{padding:56px 80px;box-sizing:border-box;height:1080px;background:radial-gradient(900px 400px at 50% -10%,rgba(236,200,92,.12),transparent 70%),#0e0e0d}
  h1{font-size:52px;letter-spacing:-.03em;margin:0 0 6px} .sub{color:#a8a297;font-size:20px;margin-bottom:30px}
  .grid{display:grid;grid-template-columns:1.1fr 1fr;gap:48px}
  table{border-collapse:collapse;width:100%;font-size:18px} td,th{padding:9px 10px;border-bottom:1px solid #2a2824;text-align:left}
  th{color:#7d786e;font-weight:500;font-size:15px} td:not(:first-child){font-family:"JetBrains Mono",monospace;color:#ecc85c}
  .c{display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid #2a2824;font-size:18px} .c b{font-family:"JetBrains Mono",monospace;color:#ecc85c;font-weight:500}
  h2{font-size:16px;color:#7d786e;font-weight:500;margin:0 0 10px;letter-spacing:.02em}
  .scores{display:grid;grid-template-columns:1fr 1fr;gap:0 28px;margin-top:22px} .s{display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid #2a2824;font-size:16px} .s b{color:#ecc85c;font-family:"JetBrains Mono",monospace}
</style></head><body>
  <h1>Scorecard</h1><div class="sub">bun run qa · ${report.ranAt?.slice(0, 16).replace("T", " ")} UTC${critiques ? ` · critique iteration ${critiques.iteration}` : ""}</div>
  <div class="grid">
    <div><h2>LIGHTHOUSE, MOBILE</h2><table><tr><th>Page</th><th>Perf</th><th>A11y</th><th>BP</th><th>SEO</th><th>LCP</th><th>CLS</th></tr>${lhRows}</table>
      ${scoreRows ? `<h2 style="margin-top:28px">CRITIQUE SCORES (1–10)</h2><div class="scores">${scoreRows}</div>` : ""}</div>
    <div><h2>AUTOMATED CHECKS</h2>${checks.map(([name, value]) => `<div class="c"><span>${name}</span><b>${value}</b></div>`).join("")}</div>
  </div>
</body></html>`);
await wait(9000);

// ------------------------------------------------------------------ encode
const duration = (Date.now() - started) / 1000;
const video = page.video()!;
await context.close();
const webm = await video.path();
await browser.close();
server.stop(true);

const hms = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const chapterLines = [`00:00 Intro`, ...chapters.map((item) => `${hms(item.at)} ${item.title.replace(/^\d+ · /, "")}`)];
writeFileSync(join(out, "semola-e2e-qa.chapters.txt"), `${chapterLines.join("\n")}\n`);

const metadata = [";FFMETADATA1", "title=semo.la QA walkthrough"];
const marks = [{ title: "Intro", at: 0 }, ...chapters];
marks.forEach((item, index) => {
  const end = index + 1 < marks.length ? marks[index + 1]!.at : duration;
  metadata.push("[CHAPTER]", "TIMEBASE=1/1000", `START=${Math.round(item.at * 1000)}`, `END=${Math.round(end * 1000)}`, `title=${item.title.replace(/^\d+ · /, "")}`);
});
writeFileSync(join(tmp, "chapters.ffmeta"), `${metadata.join("\n")}\n`);

const encode = Bun.spawnSync(
  [ffmpegBin, "-y", "-loglevel", "error", "-i", webm, "-i", join(tmp, "chapters.ffmeta"), "-map_metadata", "1", "-map_chapters", "1",
    "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-r", "30", "-movflags", "+faststart", join(out, "semola-e2e-qa.mp4")],
  { stdout: "inherit", stderr: "inherit" },
);
if (encode.exitCode !== 0) throw new Error("ffmpeg failed");
console.log(`video: qa/semola-e2e-qa.mp4, ${hms(duration)}, ${chapters.length} chapters`);
process.exit(0);
