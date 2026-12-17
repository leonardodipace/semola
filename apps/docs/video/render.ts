// Renders the launch video: builds src/data.js from the repository, serves
// apps/docs/ locally, screenshots every frame with Playwright at 60 fps, encodes
// with ffmpeg (Docker, or the repo's ffmpeg-static if Docker is down), then writes the poster frames and contact sheets.
//
//   bun video/render.ts                      both formats, full render
//   bun video/render.ts --format 16x9        one format
//   bun video/render.ts --stills 0.5,3,12.2  QA stills only, into .frames/stills/
//   bun video/render.ts --skip-frames        re-encode existing frames
import { $ } from "bun";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright";

const VIDEO = import.meta.dir;
const SITE = resolve(VIDEO, "..");
const FRAMES = join(VIDEO, ".frames");
const FFMPEG_IMAGE = "linuxserver/ffmpeg:latest";
const MAX_BYTES = 15 * 1024 * 1024;

const FORMATS = {
  "16x9": { w: 1920, h: 1080, poster: 2.9 },
  "4x5": { w: 1080, h: 1350, poster: 2.9 },
} as const;
type Format = keyof typeof FORMATS;

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};
const formats = (option("format") ? [option("format")] : Object.keys(FORMATS)) as Format[];
const stills = option("stills")?.split(",").map(Number);
const workers = Number(option("workers") ?? 6);

await $`bun ${join(VIDEO, "build-data.ts")}`;

// Static server for apps/docs/, so the page can load the site's fonts and logo.
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const path = decodeURIComponent(new URL(request.url).pathname);
    const file = Bun.file(join(SITE, path));
    if (!path.startsWith("/video/src/") && !path.startsWith("/src/fonts/") && !path.startsWith("/src/assets/")) {
      return new Response("not found", { status: 404 });
    }
    return (await file.exists()) ? new Response(file) : new Response("not found", { status: 404 });
  },
});

const browser = await chromium.launch();

const open = async (format: Format) => {
  const { w, h } = FORMATS[format];
  const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  await page.goto(`http://localhost:${server.port}/video/src/index.html?w=${w}&h=${h}`);
  const ok = await page.evaluate(() => (window as any).videoReady);
  if (!ok || errors.length) {
    const detail = await page.evaluate(() => (window as any).videoError);
    throw new Error(`page failed (${format}): ${detail ?? ""} ${errors.join("\n")}`);
  }
  return page;
};

const shoot = async (page: Page, t: number, path: string) => {
  await page.evaluate((time) => (window as any).seek(time), t);
  await page.screenshot({ path, type: "png", animations: "disabled", caret: "hide" });
};

// ffmpeg runs in Docker. When the Docker daemon is not running, fall back to
// the ffmpeg-static binary the site already has as a devDependency (same
// libx264 encoder, same arguments). Paths are written as /work/... and mapped.
const useDocker = !flag("local-ffmpeg") && (await $`docker info`.quiet().nothrow()).exitCode === 0;
const LOCAL_FFMPEG = join(SITE, "node_modules/ffmpeg-static", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
if (!useDocker) console.log(`Docker is not running: encoding with ${LOCAL_FFMPEG}`);
// drawtext needs a font file outside the container (no fontconfig default on Windows).
const LABEL_FONT = useDocker ? "" : process.platform === "win32" ? "fontfile=C\\\\:/Windows/Fonts/arial.ttf:" : "";

const docker = async (...ffmpegArgs: string[]) => {
  const root = VIDEO.replace(/\\/g, "/");
  const result = useDocker
    ? await $`docker run --rm -v ${`${root}:/work`} ${FFMPEG_IMAGE} -hide_banner -loglevel error -y ${ffmpegArgs}`.nothrow()
    : await $`${LOCAL_FFMPEG} -hide_banner -loglevel error -y ${ffmpegArgs.map((arg) => arg.replace(/^\/work\//, `${root}/`))}`.nothrow();
  if (result.exitCode !== 0) throw new Error(`ffmpeg failed: ${result.stderr.toString()}`);
};

try {
  if (stills) {
    const dir = join(FRAMES, "stills");
    mkdirSync(dir, { recursive: true });
    for (const format of formats) {
      const page = await open(format);
      for (const t of stills) await shoot(page, t, join(dir, `${format}-${t.toFixed(2)}.png`));
      await page.context().close();
    }
    console.log(`stills: ${dir}`);
  } else {
    for (const format of formats) {
      const { poster } = FORMATS[format];
      const dir = join(FRAMES, format);
      const pageCheck = await open(format);
      const { fps, duration } = await pageCheck.evaluate(() => ({ fps: (window as any).FPS, duration: (window as any).DURATION }));
      const total = Math.round(fps * duration);

      if (!flag("skip-frames")) {
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
        const started = performance.now();
        const pages = [pageCheck, ...(await Promise.all(Array.from({ length: workers - 1 }, () => open(format))))];
        let done = 0;
        await Promise.all(
          pages.map(async (page, worker) => {
            for (let i = worker; i < total; i += pages.length) {
              await shoot(page, i / fps, join(dir, `${String(i).padStart(5, "0")}.png`));
              if (++done % 300 === 0) console.log(`${format}: ${done}/${total} frames`);
            }
          }),
        );
        console.log(`${format}: ${total} frames in ${((performance.now() - started) / 1000).toFixed(0)} s`);
        for (const page of pages.slice(1)) await page.context().close();
      }
      if (readdirSync(dir).length !== total) throw new Error(`${format}: expected ${total} frames`);

      // Poster: the same page, parked on one frame.
      await shoot(pageCheck, poster, join(VIDEO, `semola-x-${format}-poster.png`));
      await pageCheck.context().close();

      // Encode. Lower quality one notch at a time until it fits X's budget we set (15 MB).
      const out = `semola-x-${format}.mp4`;
      for (let crf = 18; crf <= 30; crf += 2) {
        await docker(
          "-framerate", String(fps),
          "-i", `/work/.frames/${format}/%05d.png`,
          "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
          "-c:v", "libx264", "-preset", "slow", "-crf", String(crf),
          "-profile:v", "high", "-level", "4.2",
          "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
          "-movflags", "+faststart", "-an",
          `/work/${out}`,
        );
        const bytes = statSync(join(VIDEO, out)).size;
        console.log(`${out}: crf ${crf}, ${(bytes / 1024 / 1024).toFixed(2)} MB`);
        if (bytes <= MAX_BYTES) break;
      }

      // Contact sheet: one frame per second.
      const sheet = format === "16x9" ? "contact-sheet.png" : `contact-sheet-${format}.png`;
      const cols = format === "16x9" ? 6 : 7;
      const rows = Math.ceil(Math.ceil(duration) / cols);
      await docker(
        "-i", `/work/${out}`,
        // Every 60th frame is exactly t = 0 s, 1 s, 2 s...; after select, n counts those seconds.
        "-vf", `select=not(mod(n\\,${fps})),scale=${format === "16x9" ? 400 : 260}:-1,drawtext=${LABEL_FONT}text=%{n}s:x=w-tw-10:y=h-th-10:fontsize=20:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=5,tile=${cols}x${rows}:padding=8:margin=8:color=0x111215`,
        "-fps_mode", "passthrough", "-frames:v", "1",
        `/work/${sheet}`,
      );
      console.log(`${format}: ${sheet}`);
    }
  }
} finally {
  await browser.close();
  server.stop(true);
}

if (!existsSync(join(VIDEO, "src/data.js"))) throw new Error("data.js missing");
