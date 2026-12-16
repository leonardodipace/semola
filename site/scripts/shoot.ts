// Screenshots: bun scripts/shoot.ts [paths... | --all] [--widths=375,1280] [--themes=dark,light] [--viewport] [--out=dir]
import { mkdirSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { chromium } from "playwright";
import { serve } from "./serve.js";

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;
const dist = join(import.meta.dir, "..", "dist");
const builtPages = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "_astro" || name === "og" ? [] : builtPages(path);
    if (!name.endsWith(".html")) return [];
    const route = `/${relative(dist, path).replace(/\\/g, "/").replace(/\.html$/, "").replace(/^index$/, "")}`;
    return [route === "/404" ? "/this-page-does-not-exist" : route];
  });
const paths = args.includes("--all") ? builtPages(dist).sort() : args.filter((arg) => !arg.startsWith("--"));
const widths = option("widths", "375,768,1280,1728").split(",").map(Number);
const themes = option("themes", "dark,light").split(",");
const full = !args.includes("--viewport");
const outDir = join(import.meta.dir, "..", option("out", "qa/screenshots"));
mkdirSync(outDir, { recursive: true });

const server = serve(4400);
const browser = await chromium.launch();
for (const theme of themes) {
  const context = await browser.newContext({ colorScheme: theme as "dark" | "light", deviceScaleFactor: 1 });
  await context.addInitScript((value) => localStorage.setItem("theme", value), theme);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  page.on("pageerror", (error) => errors.push(error.message));
  for (const path of paths.length ? paths : ["/"]) {
    for (const width of widths) {
      await page.setViewportSize({ width, height: width < 800 ? 812 : 900 });
      await page.goto(`${server.url.href.replace(/\/$/, "")}${path}`, { waitUntil: "networkidle" });
      await page.evaluate(() => document.querySelectorAll("[data-reveal]").forEach((element) => element.classList.add("is-visible")));
      // content-visibility: auto sections are not painted in full-page captures.
      await page.addStyleTag({ content: ".defer{content-visibility:visible!important}" });
      await page.waitForTimeout(800);
      const slug = path === "/" ? "home" : path === "/this-page-does-not-exist" ? "404" : path.slice(1).replace(/\//g, "-");
      const name = `${slug}-${width}-${theme}.png`;
      if (args.includes("--sections")) {
        const sections = await page.locator("main > section, main > div > section, main section.section, main .hero").all();
        let index = 0;
        for (const section of sections) {
          await section.screenshot({ path: join(outDir, name.replace(".png", `-s${index++}.png`)) });
        }
      } else {
        await page.screenshot({ path: join(outDir, name), fullPage: full });
      }
      console.log(name);
    }
  }
  if (errors.length) console.log(`console errors (${theme}):`, errors);
  await context.close();
}
await browser.close();
server.stop();
