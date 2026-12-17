// The site's audit: bun scripts/qa.ts [--no-external] [--no-lighthouse] [--pages=/,/why]
//
// Checks, against the built dist/ served like Cloudflare serves it:
//   html      html-validate on every page
//   links     every internal href/src resolves, every #fragment exists, every external URL answers
//   browser   per page and theme: console errors, failed requests, axe (WCAG 2.2 AA), layout shift
//             while scrolling, horizontal overflow at 375px
//   keyboard  skip link first, ⌘K and / open search, Escape closes, focus returns
//   motion    with reduced motion, revealed content is visible without waiting
//   budget    JavaScript shipped by the home page, gzipped
//   spelling  cspell over the site's own copy
//   lighthouse mobile scores and Core Web Vitals for the key pages
//
// Writes qa/report.json and exits non-zero if anything fails.
import AxeBuilder from "@axe-core/playwright";
import { HtmlValidate } from "html-validate";
import lighthouse from "lighthouse";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import { type Browser, chromium } from "playwright";
import { classStates, pseudoStates } from "./check-states.ts";
import { serve } from "./serve.js";

// Removes every match, repeating until the text stops changing.
const stripAll = (text: string, pattern: RegExp) => {
  let previous: string;
  let current = text;
  do {
    previous = current;
    current = current.replace(pattern, "");
  } while (current !== previous);
  return current;
};

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1];

const PORT = 4455;
const DEBUG_PORT = 9355;
const server = serve(PORT);
const base = `http://localhost:${PORT}`;
const failures: string[] = [];
const report: Record<string, unknown> = { ranAt: new Date().toISOString() };
const fail = (section: string, message: string) => failures.push(`[${section}] ${message}`);
const log = (message: string) => console.log(message);

const walk = (dir: string, ext: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path, ext);
    return name.endsWith(ext) ? [path] : [];
  });

const htmlFiles = walk(dist, ".html");
const pathOf = (file: string) => {
  const rel = relative(dist, file).replace(/\\/g, "/").replace(/\.html$/, "");
  return rel === "index" ? "/" : `/${rel}`;
};
const allPages = htmlFiles.map(pathOf).filter((path) => path !== "/404").sort();
const pages = option("pages")?.split(",") ?? allPages;

// ---------------------------------------------------------------- html
{
  const validator = new HtmlValidate({
    extends: ["html-validate:recommended"],
    rules: {
      "no-inline-style": "off", // CSS custom properties per element (bar widths, reveal order)
      "long-title": "off",
      "no-trailing-whitespace": "off",
      "attribute-boolean-style": "off",
      "doctype-style": "off",
      "void-style": "off",
      // The search dialog is an ARIA combobox with a listbox of links, which <select> cannot express.
      "prefer-native-element": ["error", { exclude: ["listbox"] }],
      // HTML5 ids may start with a digit; the reference has headings such as "1. Define a table".
      "valid-id": ["error", { relaxed: true }],
    },
  });
  const issues: string[] = [];
  for (const file of htmlFiles) {
    const result = await validator.validateFile(file);
    for (const message of result.results.flatMap((entry) => entry.messages)) {
      if (message.severity < 2) continue;
      issues.push(`${pathOf(file)}:${message.line}:${message.column} ${message.ruleId} ${message.message}`);
    }
  }
  report.html = { files: htmlFiles.length, errors: issues };
  for (const issue of issues) fail("html", issue);
  log(`html: ${htmlFiles.length} files, ${issues.length} errors`);
}

// ---------------------------------------------------------------- links
{
  const idsOf = new Map<string, Set<string>>();
  const ids = (file: string) => {
    if (!idsOf.has(file)) {
      const html = readFileSync(file, "utf8");
      idsOf.set(file, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]!)));
    }
    return idsOf.get(file)!;
  };
  const resolveFile = (path: string) => {
    const clean = decodeURIComponent(path).replace(/\/+$/, "") || "/";
    const candidates = clean === "/" ? ["index.html"] : [clean.slice(1), `${clean.slice(1)}.html`];
    for (const candidate of candidates) {
      const file = join(dist, candidate);
      try {
        if (statSync(file).isFile()) return file;
      } catch {}
    }
    return null;
  };
  const redirects = readFileSync(join(root, "public/_redirects"), "utf8")
    .split("\n")
    .map((line) => line.trim().split(/\s+/)[0])
    .filter(Boolean) as string[];

  const external = new Map<string, string[]>();
  let internalCount = 0;
  const broken: string[] = [];
  for (const file of htmlFiles) {
    const html = stripAll(stripAll(readFileSync(file, "utf8"), /<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi), /<pre\b[\s\S]*?<\/pre\b[^>]*>/gi);
    const from = pathOf(file);
    for (const match of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
      const raw = match[1]!.replace(/&amp;/g, "&");
      if (/^(mailto:|tel:|data:|javascript:)/.test(raw)) continue;
      if (/^https?:\/\//.test(raw)) {
        const url = raw.replace(/^https:\/\/semo\.la(?=\/|$)/, "");
        if (url !== raw) {
          // Absolute links to this site (canonical, OG): check them as internal.
          if (url === "" || url.startsWith("/")) {
            const [path] = (url || "/").split("#");
            if (!resolveFile(path!.split("?")[0]!)) broken.push(`${from} -> ${raw}`);
          }
          continue;
        }
        external.set(raw, [...(external.get(raw) ?? []), from]);
        continue;
      }
      internalCount++;
      const target = new URL(raw, `${base}${from}`);
      const path = target.pathname;
      const fileFor = resolveFile(path);
      if (!fileFor) {
        if (!redirects.includes(path)) broken.push(`${from} -> ${raw}`);
        continue;
      }
      const fragment = decodeURIComponent(target.hash.slice(1));
      if (fragment && fileFor.endsWith(".html") && !ids(fileFor).has(fragment)) broken.push(`${from} -> ${raw} (no #${fragment})`);
    }
  }

  const externalResults: Record<string, number | string> = {};
  if (!flag("no-external")) {
    const urls = [...external.keys()];
    // npmjs.com answers scripted requests with a 403 challenge at random. A
    // package page exists when the registry knows the package, so ask it.
    const probeOf = (url: string) => {
      const npmPackage = url.match(/^https:\/\/www\.npmjs\.com\/package\/((?:@[^/]+\/)?[^/?#]+)/)?.[1];
      return npmPackage ? `https://registry.npmjs.org/${npmPackage}` : url;
    };
    const check = async (url: string) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const response = await fetch(probeOf(url), {
            method: "GET",
            redirect: "follow",
            signal: AbortSignal.timeout(15_000),
            headers: { "user-agent": "Mozilla/5.0 (link check)", accept: "text/html,*/*" },
          });
          await response.body?.cancel();
          if (response.status === 429) {
            await Bun.sleep(2_000 * (attempt + 1));
            continue;
          }
          return response.status;
        } catch (error) {
          if (attempt === 2) return (error as Error).message;
        }
      }
      return 429;
    };
    for (let index = 0; index < urls.length; index += 6) {
      const batch = urls.slice(index, index + 6);
      const statuses = await Promise.all(batch.map(check));
      batch.forEach((url, position) => {
        externalResults[url] = statuses[position]!;
      });
    }
    for (const [url, status] of Object.entries(externalResults)) {
      if (typeof status !== "number" || status >= 400) broken.push(`${external.get(url)![0]} -> ${url} (${status})`);
    }
  }
  report.links = { internal: internalCount, external: external.size, broken };
  for (const item of broken) fail("links", item);
  log(`links: ${internalCount} internal, ${external.size} external, ${broken.length} broken`);
}

// ---------------------------------------------------------------- browser
const browser: Browser = await chromium.launch({ args: [`--remote-debugging-port=${DEBUG_PORT}`] });
{
  const results: Record<string, unknown>[] = [];
  const browserPages = [...pages, "/this-page-does-not-exist"];
  for (const theme of ["dark", "light"] as const) {
    const context = await browser.newContext({ colorScheme: theme, viewport: { width: 1280, height: 900 } });
    await context.addInitScript((value) => {
      localStorage.setItem("theme", value);
      (window as unknown as { __cls: number }).__cls = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
          if (!entry.hadRecentInput) (window as unknown as { __cls: number }).__cls += entry.value;
        }
      }).observe({ type: "layout-shift", buffered: true });
    }, theme);
    for (const path of browserPages) {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("console", (message) => {
        if (message.type() === "error" && !/status of 404/.test(message.text())) errors.push(message.text());
      });
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("requestfailed", (request) => errors.push(`request failed: ${request.url()}`));
      const response = await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
      const expected = path === "/this-page-does-not-exist" ? 404 : 200;
      if (response?.status() !== expected) fail("browser", `${path} returned ${response?.status()}`);

      // Scroll the whole page so lazy content and reveals run, then measure shift.
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 600) {
          window.scrollTo(0, y);
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        window.scrollTo(0, 0);
      });
      await page.waitForTimeout(700);
      // Let reveal transitions finish so axe measures settled colours, not a cell mid-fade.
      // Infinite loops (the hero popups) and scroll-driven fades never finish, so skip them.
      // Animations inside a content-visibility subtree that is skipped do not advance, so cap the wait.
      await page.evaluate(() =>
        Promise.race([
          Promise.all(
            document
              .getAnimations()
              .filter((animation) => animation.timeline === document.timeline && animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY)
              .map((animation) => animation.finished.catch(() => undefined)),
          ),
          new Promise((resolve) => setTimeout(resolve, 3000)),
        ]),
      );
      const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);

      const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
      const violations = axe.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        nodes: violation.nodes.slice(0, 3).map((node) => node.target.join(" ")),
      }));

      results.push({ path, theme, cls, errors, violations });
      for (const error of errors) fail("browser", `${path} (${theme}) console: ${error}`);
      for (const violation of violations) fail("axe", `${path} (${theme}) ${violation.id}: ${violation.nodes.join(", ")}`);
      if (cls > 0) fail("cls", `${path} (${theme}) layout shift ${cls.toFixed(4)}`);
      await page.close();
    }
    await context.close();
  }

  // Horizontal overflow on a small phone.
  const mobile = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const overflow: string[] = [];
  for (const path of pages) {
    const page = await mobile.newPage();
    await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    if (width > 375) overflow.push(`${path} is ${width}px wide`);
    await page.close();
  }
  await mobile.close();
  for (const item of overflow) fail("mobile", item);
  report.browser = { results, overflow };
  log(`browser: ${results.length} page loads, ${failures.filter((item) => /^\[(browser|axe|cls)\]/.test(item)).length} problems, ${overflow.length} overflowing at 375px`);
}

// ---------------------------------------------------------------- keyboard and motion
{
  const problems: string[] = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${base}/`, { waitUntil: "networkidle" });
  await page.keyboard.press("Tab");
  const first = await page.evaluate(() => document.activeElement?.textContent?.trim());
  if (!/skip/i.test(first ?? "")) problems.push(`first Tab stop is "${first}", expected the skip link`);
  await page.keyboard.press("Enter");
  const afterSkip = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  if (afterSkip !== "main") problems.push(`skip link moved focus to ${afterSkip}, expected #main`);

  await page.keyboard.press("Control+k");
  if (!(await page.locator("dialog[data-search][open]").count())) problems.push("Ctrl+K did not open search");
  await page.keyboard.type("queue retries");
  await page.waitForTimeout(300);
  const hits = await page.locator("[data-search-results] [role=option]").count();
  if (hits === 0) problems.push('search for "queue retries" returned nothing');
  const emptyShown = await page.evaluate(() => {
    const empty = document.querySelector("[data-search-empty]");
    return empty ? getComputedStyle(empty).display !== "none" : false;
  });
  if (hits > 0 && emptyShown) problems.push('search shows "No matches" under its results');
  // A module's name finds its module or reference page first, not a section of it.
  for (const name of ["workflow", "queue", "orm", "api"]) {
    await page.locator("[data-search] input").fill(name);
    await page.waitForTimeout(150);
    const first = await page.locator("[data-search-results] [role=option] a").first().getAttribute("href");
    if (first !== `/modules/${name}` && first !== `/docs/${name}`) problems.push(`search for "${name}" lists ${first} first`);
  }
  await page.keyboard.press("Escape");
  if (await page.locator("dialog[data-search][open]").count()) problems.push("Escape did not close search");
  await page.keyboard.press("/");
  if (!(await page.locator("dialog[data-search][open]").count())) problems.push("/ did not open search");
  await page.keyboard.press("Escape");

  // Every interactive element shows a visible focus indicator.
  const unfocusable = await page.evaluate(async () => {
    const bad: string[] = [];
    const items = [...document.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), select, input")].filter((element) => element.offsetParent);
    for (const element of items.slice(0, 60)) {
      element.focus({ focusVisible: true } as FocusOptions);
      const style = getComputedStyle(element);
      const visible = (style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0) || style.boxShadow !== "none";
      if (!visible && document.activeElement === element) bad.push(element.outerHTML.slice(0, 80));
    }
    return bad;
  });
  for (const item of unfocusable) problems.push(`no visible focus: ${item}`);

  // Styles that fail silently: a scoped selector that never matches, or a declaration the
  // minifier rewrote into one the browser drops. Each of these shipped broken once.
  const silent = await page.evaluate(() => {
    const bad: string[] = [];
    for (const element of document.querySelectorAll(".enter")) {
      if (getComputedStyle(element).animationName === "none") bad.push(`hero entrance does not run on ${element.className}`);
    }
    if (CSS.supports("animation-timeline: scroll()")) {
      const pre = document.querySelector(".code pre");
      if (pre && getComputedStyle(pre).animationName === "none") bad.push("code edge fades do not run");
    }
    const nav = document.querySelector(".nav");
    if (nav && CSS.supports("backdrop-filter: blur(1px)") && getComputedStyle(nav).backdropFilter === "none") bad.push("the nav has no backdrop blur");
    return bad;
  });
  problems.push(...silent);

  // Hovering an identifier in the hero code shows its compiler type in a popup that
  // stays inside the viewport, and the popup closes when the pointer leaves.
  await page.goto(`${base}/`, { waitUntil: "networkidle" });
  const heroTokens = page.locator(".stage .ts-hover");
  if ((await heroTokens.count()) < 5) problems.push(`the hero code has ${await heroTokens.count()} hoverable identifiers, expected at least 5`);
  else {
    await heroTokens.nth(2).scrollIntoViewIfNeeded();
    await heroTokens.nth(2).hover();
    await page.waitForTimeout(300);
    const popup = await page.evaluate(() => {
      const element = document.getElementById("ts-popup");
      if (!element || element.hidden) return "no popup after hovering a hero identifier";
      const box = element.getBoundingClientRect();
      if (!element.textContent?.trim()) return "the hero type popup is empty";
      if (box.left < 0 || box.right > document.documentElement.clientWidth || box.top < 0 || box.bottom > innerHeight) return "the hero type popup overflows the viewport";
      return "";
    });
    if (popup) problems.push(popup);
    await page.mouse.move(5, 5);
    await page.waitForTimeout(400);
    if (await page.evaluate(() => document.getElementById("ts-popup")?.hidden === false)) problems.push("the hero type popup stays open after the pointer leaves");
  }

  // Every button variant changes on hover. .btn-secondary:hover once set its resting colours again.
  for (const variant of [".btn-primary", ".btn-secondary", ".btn-ghost"]) {
    const button = page.locator(`${variant}:visible`).first();
    if (!(await button.count())) continue;
    const paint = () => button.evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.backgroundColor, style.borderColor, style.color].join("|");
    });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(250);
    const rest = await paint();
    await button.hover();
    await page.waitForTimeout(250);
    if ((await paint()) === rest) problems.push(`${variant} looks the same on hover`);
  }

  // Links in running text change on hover. Page-level rules once set the colour they already had.
  for (const path of ["/why", "/manifesto", "/modules/workflow", "/docs/queue"]) {
    await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
    const links = page.locator(":is(:is(p, dd) a:not([class]), .prose li a):visible");
    const count = Math.min(await links.count(), 4);
    for (let index = 0; index < count; index++) {
      const link = links.nth(index);
      const paint = () => link.evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.color, style.textDecorationColor, style.textDecorationLine].join("|");
      });
      await link.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await page.waitForTimeout(200);
      const rest = await paint();
      await link.hover();
      await page.waitForTimeout(200);
      if ((await paint()) === rest) problems.push(`${path}: link "${(await link.textContent())?.trim()}" looks the same on hover`);
    }
  }

  // The search highlight follows the pointer as well as the arrow keys.
  await page.goto(`${base}/`, { waitUntil: "networkidle" });
  await page.keyboard.press("Control+k");
  await page.locator("[data-search-input]").fill("queue");
  await page.waitForSelector("#search-option-3");
  await page.locator("#search-option-3").hover();
  if ((await page.locator("#search-option-3").getAttribute("aria-selected")) !== "true") problems.push("search: hovering a result does not select it");
  await page.keyboard.press("Escape");

  // In-page links land one spacing step below the nav, not two offsets below it.
  await page.goto(`${base}/docs/queue#shutdown`, { waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  const landing = await page.evaluate(() => {
    const nav = document.querySelector(".nav")?.getBoundingClientRect().bottom ?? 0;
    const target = document.getElementById("shutdown")?.getBoundingClientRect().top;
    return target === undefined ? null : Math.round(target - nav);
  });
  if (landing === null) problems.push("/docs/queue has no #shutdown heading");
  else if (Math.abs(landing - 24) > 6) problems.push(`/docs/queue#shutdown lands ${landing}px below the nav, expected 24`);

  // Reference copy buttons swap to a check in place, like every other copy button.
  const plainCopy = await page.evaluate(() => [...document.querySelectorAll(".pre-copy")].filter((button) => !button.querySelector(".idle") || !button.querySelector(".done")).length);
  if (plainCopy > 0) problems.push(`${plainCopy} reference copy buttons on /docs/queue have no copied state`);

  // The docs TOC follows the scroll position, including jumps with End and Home.
  await page.goto(`${base}/docs/getting-started`, { waitUntil: "networkidle" });
  const current = () => page.locator('.toc a[aria-current="true"]').getAttribute("href");
  const tocLinks = await page.locator(".toc a").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  await page.keyboard.press("End");
  await page.waitForTimeout(400);
  if ((await current()) !== tocLinks.at(-1)) problems.push(`docs TOC: after End, ${await current()} is current, expected ${tocLinks.at(-1)}`);
  await page.keyboard.press("Home");
  await page.waitForTimeout(400);
  if ((await current()) !== tocLinks[0]) problems.push(`docs TOC: after Home, ${await current()} is current, expected ${tocLinks[0]}`);

  // Arming the reveal hides the workflow ledger's pills at once, not with the play-in's stagger.
  await page.goto(`${base}/modules/workflow`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => document.documentElement.classList.contains("reveal-armed"));
  await page.waitForTimeout(100);
  const litEarly = await page.evaluate(() =>
    [...document.querySelectorAll(".ledger:not(.is-visible) .pill")].filter((pill) => getComputedStyle(pill).opacity !== "0").length,
  );
  if (litEarly > 0) problems.push(`${litEarly} ledger pills are still visible after arming on /modules/workflow`);

  await page.goto(`${base}/modules/api`, { waitUntil: "networkidle" });
  const heroGrid = await page.evaluate(() => {
    const meta = document.querySelector(".module-hero .hero-spec")?.getBoundingClientRect();
    const title = document.querySelector(".module-hero h1")?.getBoundingClientRect();
    return meta && title ? meta.left >= title.right - 1 : false;
  });
  if (!heroGrid) problems.push("module hero: the spec card is not to the right of the H1 at 1280px");
  await context.close();

  // At a laptop height, the docs sidebar and TOC keep their current link in view: both
  // scroll inside their own box, and once neither ever scrolled itself. "In view" means
  // clear of the 32 px edge fades, not merely inside the box.
  const laptop = await browser.newContext({ reducedMotion: "no-preference", viewport: { width: 1280, height: 720 } });
  const short = await laptop.newPage();
  const inBox = (box: string, link: string) =>
    short.evaluate(
      ([box, link]) => {
        const frame = document.querySelector(box)?.getBoundingClientRect();
        const at = (link === ":focus" ? document.activeElement : document.querySelector(link))?.getBoundingClientRect();
        return frame && at ? at.top >= frame.top + 32 && at.bottom <= frame.bottom - 32 : false;
      },
      [box, link] as const,
    );
  await short.goto(`${base}/docs/extra`, { waitUntil: "load" });
  await short.waitForTimeout(300);
  if (!(await inBox(".sidebar", '.sidebar-desktop [aria-current="page"]'))) problems.push("/docs/extra at 1280x720: its sidebar link is out of view");
  await short.goto(`${base}/docs/cron`, { waitUntil: "networkidle" });
  for (const key of ["End", "Home"]) {
    await short.keyboard.press(key);
    await short.waitForTimeout(900);
    if (!(await inBox(".toc", '.toc a[aria-current="true"]'))) problems.push(`/docs/cron at 1280x720: after ${key}, the current TOC link is out of view`);
  }
  // Keyboard entry into the TOC: the focused link is in view, and the TOC does not follow
  // the page away from it.
  await short.locator(".doc-foot .edit").focus();
  await short.waitForTimeout(900);
  await short.keyboard.press("Tab");
  await short.waitForTimeout(900);
  const focusedInToc = await short.evaluate(() => !!document.activeElement?.closest(".toc"));
  if (!focusedInToc) problems.push("/docs/cron: Tab from the edit link does not reach the TOC");
  else if (!(await inBox(".toc", ":focus"))) problems.push("/docs/cron at 1280x720: the TOC link focused by Tab is out of view");
  // The wheel over the TOC scrolls the TOC, and following the page never snaps it back.
  await short.goto(`${base}/docs/cron`, { waitUntil: "networkidle" });
  const tocBox = (await short.locator(".toc").boundingBox())!;
  await short.mouse.move(tocBox.x + tocBox.width / 2, tocBox.y + tocBox.height / 2);
  let lastTop = 0;
  let snapped = 0;
  for (let tick = 0; tick < 40; tick++) {
    await short.mouse.wheel(0, 120);
    await short.waitForTimeout(60);
    const top = await short.locator(".toc").evaluate((toc) => toc.scrollTop);
    if (top < lastTop - 1) snapped++;
    lastTop = top;
  }
  if (snapped > 0) problems.push(`/docs/cron: the TOC jumped back ${snapped} times while the wheel scrolled it down`);
  // A pointer left resting on the TOC (it is sticky, so it stays under the pointer) holds
  // the follow back only briefly: after End, the TOC catches up without another scroll.
  await short.goto(`${base}/docs/cron`, { waitUntil: "networkidle" });
  const restBox = (await short.locator(".toc").boundingBox())!;
  await short.mouse.move(restBox.x + restBox.width / 2, restBox.y + restBox.height - 120);
  await short.keyboard.press("End");
  await short.waitForTimeout(2800);
  if (!(await inBox(".toc", '.toc a[aria-current="true"]'))) problems.push("/docs/cron at 1280x720: with the pointer resting on the TOC, End leaves the current link out of view");
  await short.mouse.move(0, 0);

  // The wheel over a sidebar or TOC that fits its box scrolls the page. Wheel containment
  // on the boxes once swallowed it on every wide screen.
  const wide = await browser.newContext({ viewport: { width: 1920, height: 950 } });
  const widePage = await wide.newPage();
  await widePage.goto(`${base}/docs/queue`, { waitUntil: "networkidle" });
  for (const box of [".sidebar", ".toc"]) {
    await widePage.evaluate(() => window.scrollTo(0, 0));
    const area = (await widePage.locator(box).boundingBox())!;
    await widePage.mouse.move(area.x + area.width / 2, area.y + Math.min(area.height / 2, 200));
    for (let tick = 0; tick < 5; tick++) {
      await widePage.mouse.wheel(0, 120);
      await widePage.waitForTimeout(60);
    }
    await widePage.waitForTimeout(300);
    if ((await widePage.evaluate(() => window.scrollY)) === 0) problems.push(`/docs/queue at 1920x950: the wheel over ${box} does not scroll the page`);
  }
  await wide.close();

  await laptop.close();

  // The desktop edge fade stays off the phone docs bar.
  const phone = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const phonePage = await phone.newPage();
  await phonePage.goto(`${base}/docs/queue`, { waitUntil: "domcontentloaded" });
  const phoneMask = await phonePage.locator(".sidebar").evaluate((sidebar) => getComputedStyle(sidebar).maskImage);
  if (phoneMask !== "none") problems.push(`/docs/queue at 375px: the docs bar has a mask (${phoneMask})`);
  await phone.close();

  // The RSS feed renders inline code like the page, with no raw backticks.
  const feed = await (await fetch(`${base}/changelog.xml`)).text();
  if (feed.includes("`")) problems.push("changelog.xml has raw backticks");
  if (!feed.includes("&lt;code&gt;c.header()&lt;/code&gt;")) problems.push("changelog.xml does not render c.header() as code");

  const reduced = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1280, height: 900 } });
  const still = await reduced.newPage();
  await still.goto(`${base}/`, { waitUntil: "domcontentloaded" });
  const hidden = await still.evaluate(() =>
    [...document.querySelectorAll("[data-reveal]")].filter((element) => Number.parseFloat(getComputedStyle(element).opacity) < 1).length,
  );
  if (hidden > 0) problems.push(`${hidden} elements start hidden with reduced motion on`);
  await reduced.close();

  // The module diagrams (queue, pub/sub, cron): each renders with a caption, plays only while on
  // screen, and with reduced motion holds its last frame, with the final status line showing.
  const diagrams = ["/modules/queue", "/modules/pubsub", "/modules/cron"];
  for (const motion of ["no-preference", "reduce"] as const) {
    const diagramContext = await browser.newContext({ reducedMotion: motion, viewport: { width: 1280, height: 900 } });
    const diagramPage = await diagramContext.newPage();
    for (const path of diagrams) {
      await diagramPage.goto(`${base}${path}`, { waitUntil: "networkidle" });
      const demo = diagramPage.locator("[data-demo]");
      if ((await demo.count()) !== 1) {
        problems.push(`${path}: expected one diagram, found ${await demo.count()}`);
        continue;
      }
      const caption = (await demo.locator("figcaption").textContent())?.trim() ?? "";
      if (caption.length < 40) problems.push(`${path}: the diagram has no description for screen readers`);
      await demo.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await diagramPage.waitForTimeout(1500);
      const state = await demo.evaluate((element) => {
        const running = element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length;
        const lines = [...element.querySelectorAll(".demo-status > *")].map((line) => Number.parseFloat(getComputedStyle(line).opacity));
        return { playing: element.hasAttribute("data-play"), running, lines };
      });
      if (motion === "no-preference") {
        if (!state.playing || state.running < 10) problems.push(`${path}: the diagram does not animate on screen (${state.running} running animations)`);
        await diagramPage.evaluate(() => window.scrollTo(0, 0));
        await diagramPage.waitForTimeout(300);
        if (await demo.evaluate((element) => element.hasAttribute("data-play"))) problems.push(`${path}: the diagram keeps playing off screen`);
        continue;
      }
      if (state.playing || state.running > 0) problems.push(`${path}: the diagram animates with reduced motion on`);
      const shown = state.lines.map((opacity, index) => (opacity === 1 ? index : -1)).filter((index) => index >= 0);
      if (shown.length !== 1 || shown[0] !== state.lines.length - 1) problems.push(`${path}: with reduced motion the status shows lines ${shown.join(", ")}, expected only the last`);
    }
    await diagramContext.close();
  }

  report.interaction = { problems };
  for (const problem of problems) fail("interaction", problem);
  log(`interaction: ${problems.length} problems`);
}

// ---------------------------------------------------------------- dead states
// Every hover, focus, active and class or attribute state rule must change something on
// at least one visible element, at a desktop width in dark and a phone width in light.
{
  const dead = [
    ...(await pseudoStates(browser, base, 1440, "dark")),
    ...(await pseudoStates(browser, base, 375, "light")),
    ...(await classStates(browser, base, 1440, "dark")),
    ...(await classStates(browser, base, 375, "light")),
  ];
  report.states = dead;
  for (const rule of dead) fail("states", `rule changes nothing: ${rule}`);
  log(`states: ${dead.length} rules that change nothing`);
}

// ---------------------------------------------------------------- budget
{
  const html = readFileSync(join(dist, "index.html"), "utf8");
  let bytes = 0;
  const files: Record<string, number> = {};
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)) {
    const src = match[1]!.match(/src="([^"]+)"/)?.[1];
    const type = match[1]!.match(/type="([^"]+)"/)?.[1];
    if (type && !/module|javascript/.test(type)) continue; // JSON-LD
    const code = src ? readFileSync(join(dist, src)) : Buffer.from(match[2]!);
    const size = gzipSync(code, { level: 9 }).byteLength;
    files[src ?? `inline ${match[2]!.trim().slice(0, 24)}…`] = size;
    bytes += size;
  }
  report.budget = { homeJsGzip: bytes, files };
  if (bytes > 50 * 1024) fail("budget", `home page ships ${bytes} bytes of gzipped JS`);
  log(`budget: home JS ${(bytes / 1024).toFixed(1)} KB gzipped`);
}

// ---------------------------------------------------------------- spelling
{
  const proc = Bun.spawnSync(
    ["bun", "node_modules/cspell/bin.mjs", "lint", "--no-progress", "--no-summary", "--config", "cspell.json", "src/pages/**/*.astro", "src/components/**/*.astro", "src/layouts/**/*.astro", "src/lib/site.ts", "src/data/live.json"],
    { cwd: root },
  );
  const out = proc.stdout.toString().trim();
  const issues = out ? out.split("\n") : [];
  report.spelling = issues;
  for (const issue of issues) fail("spelling", issue);
  log(`spelling: ${issues.length} unknown words`);
}

// ---------------------------------------------------------------- lighthouse
if (!flag("no-lighthouse")) {
  const targets = ["/", "/modules/api", "/modules/workflow", "/why", "/docs/getting-started", "/docs/queue", "/docs/api", "/changelog"].filter((path) => pages.includes(path));
  const scores: Record<string, unknown> = {};
  // Lighthouse varies from run to run, mostly in TBT, so each page is the median of five runs, the way
  // Lighthouse's own docs recommend. Every individual run is kept in qa/report.json.
  const RUNS = 5;
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  for (const path of targets) {
    type Run = { performance: number; accessibility: number; bestPractices: number; seo: number; lcp: number; cls: number; tbt: number };
    const runs: Run[] = [];
    for (let run = 0; run < RUNS; run++) {
      const result = await lighthouse(`${base}${path}`, {
        port: DEBUG_PORT,
        output: "json",
        logLevel: "error",
        onlyCategories: ["performance", "accessibility", "best-practices", "seo"],
      });
      const lhr = result!.lhr;
      runs.push({
        performance: lhr.categories.performance!.score!,
        accessibility: lhr.categories.accessibility!.score!,
        bestPractices: lhr.categories["best-practices"]!.score!,
        seo: lhr.categories.seo!.score!,
        lcp: lhr.audits["largest-contentful-paint"]!.numericValue!,
        cls: lhr.audits["cumulative-layout-shift"]!.numericValue!,
        tbt: lhr.audits["total-blocking-time"]!.numericValue!,
      });
    }
    const pick = (key: keyof Run) => median(runs.map((run) => run[key]));
    const entry = {
      performance: pick("performance"),
      accessibility: pick("accessibility"),
      bestPractices: pick("bestPractices"),
      seo: pick("seo"),
      lcp: pick("lcp"),
      cls: pick("cls"),
      tbt: pick("tbt"),
      runs,
    };
    scores[path] = entry;
    log(`lighthouse ${path}: perf ${entry.performance} a11y ${entry.accessibility} bp ${entry.bestPractices} seo ${entry.seo} LCP ${Math.round(entry.lcp!)}ms CLS ${entry.cls} TBT ${Math.round(entry.tbt!)}ms`);
    for (const [name, score] of Object.entries(entry).slice(0, 4)) if (score !== 1) fail("lighthouse", `${path} ${name} ${score}`);
    if (entry.lcp! > 1200) fail("lighthouse", `${path} LCP ${Math.round(entry.lcp!)}ms`);
    if (entry.cls! > 0) fail("lighthouse", `${path} CLS ${entry.cls}`);
  }
  report.lighthouse = scores;
}

await browser.close();
server.stop(true);

report.failures = failures;
writeFileSync(join(root, "qa/report.json"), `${JSON.stringify(report, null, 2)}\n`);
if (failures.length) {
  console.log(`\n${failures.length} failures:`);
  for (const item of failures.slice(0, 200)) console.log(`  ${item}`);
  process.exit(1);
}
console.log("\nQA passed.");
process.exit(0);
