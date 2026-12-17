# Launch video for X

A silent motion piece for the Semola launch post, about 27 seconds long. Every beat reads without sound.

The video makes no claim that a release can change: no module count, package count, size, version, date or measured output. It sticks to what holds by design: one package, zero runtime dependencies, typed end to end, durable workflows that resume after a crash, per-module imports, optimized for Bun, `bun add semola` and semo.la.

| File | What |
| --- | --- |
| `semola-x-16x9.mp4` | 1920×1080, 60 fps, H.264 (yuv420p, BT.709, `+faststart`), no audio track |
| `semola-x-4x5.mp4` | 1080×1350, the same piece laid out for the mobile feed |
| `semola-x-16x9-poster.png`, `semola-x-4x5-poster.png` | Thumbnails: the "Your backend stack. One package." frame |
| `contact-sheet.png`, `contact-sheet-4x5.png` | One frame per second, for review |
| `src/` | The animation: `index.html`, `video.css`, `video.js`, and the generated `data.js` |
| `build-data.ts` | Highlights the example code the video types out into `src/data.js` |
| `render.ts` | Renders frames with Playwright, encodes with ffmpeg (Docker, or the repo's `ffmpeg-static`) |

## Re-render

From `apps/docs/`:

```sh
bun run video:x                            # both formats: frames, MP4s, posters, contact sheets
bun video/render.ts --format 4x5           # one format
bun video/render.ts --stills 1.5,8,14.1    # PNG stills into video/.frames/stills/ for review
bun video/render.ts --skip-frames          # re-encode the frames already in video/.frames/
```

ffmpeg runs in Docker (`linuxserver/ffmpeg`). If the Docker daemon is not running, or you pass `--local-ffmpeg`, it uses the `ffmpeg-static` binary that is already a site devDependency, so nothing is installed natively. It also needs the Playwright Chromium the site already uses. A full render takes about 20 minutes, most of it Chromium painting blur filters in software. Frames go to `video/.frames/` (gitignored; delete it afterwards, it is about 3 GB). The encoder starts at CRF 18 and steps up until the file is under 15 MB.

To scrub by hand, serve `apps/docs/` with any static server and open `/video/src/index.html?w=1920&h=1080&t=14.1`. Use `w=1080&h=1350` for the 4:5 cut. In the console, `seek(seconds)` moves the clock.

### How it is built

- One clock. `window.seek(t)` sets every element as a pure function of `t`; there are no CSS transitions, keyframes or timers, so any frame renders the same in any order. `render.ts` shoots frame `i` at `seek(i / 60)` from six pages in parallel.
- Fonts and logo are the site's own (`src/fonts/*.woff2`, `src/assets/brand/logo-256.png`). The page waits for `document.fonts` before it measures anything.
- Code is highlighted by Shiki with the site's css-variables theme and the dark token colors from `src/styles/tokens.css`.
- Each scene lays itself out from the viewport size, so the 4:5 cut is the same page at a different size.

## Where the content comes from

Nothing is read from `src/data/*.json`, so rebuilding the site's measurements cannot change the video or break the render. The copy is fixed in `src/index.html`; the code comes from compiled, tested examples, and `build-data.ts` throws if an excerpt moves.

| On screen | Source |
| --- | --- |
| Route and client code | `examples/hero/api.ts`, `examples/hero/client.ts` |
| `const id: string` hover; `create`/`get` and `email`/`id` completions | Follow from that code: `id` is `string()` in the params schema, the router has `get` and `create`, the `User` schema has `id` and `email`. `build-data.ts` checks each line. |
| `fulfil-order`, `order-1`, the four steps, the crash in `print-label`, `exit code 1` | `examples/crash/fulfil.ts` (the step that calls `process.exit(1)`) |
| `import { Queue } from "semola/queue";` | `examples/home/toolkit.ts` |
| Module tiles | A selection of module names with the glyphs from `src/components/ModuleGlyph.astro`, ending in an "and more" tile, so it never reads as the full list |
| "Every step's result is saved in Redis", "Finished steps are skipped", "The rest never loads" | `docs/workflow.md`, `src/components/CrashDemo.astro`, the home page copy |

No competitor is named on screen.

## Suggested post

> Semola: the TypeScript backend toolkit.
>
> Typed routes with OpenAPI, Redis queues, durable workflows, a SQL ORM and more. One package, zero runtime dependencies. Optimized for Bun.
>
> bun add semola
> https://semo.la

Attach `semola-x-16x9.mp4` (or the 4:5 cut for a mobile-first post) and set the poster PNG as the thumbnail if the client asks for one.

## Scenes

Times in seconds. Neighbouring scenes overlap by a few frames for the blur-and-push transitions.

| # | Time | Scene | On screen |
| --- | --- | --- | --- |
| 1 | 0.0 – 3.9 | Hook | A swarm of squares swirls into a single gold square. "HTTP + OpenAPI + validation + queues + ORM + workflows", "Your backend stack." then "One package." on impact, "Zero runtime dependencies. Optimized for Bun." |
| 2 | 3.6 – 6.0 | Brand | The gold square becomes the logo. "Semola", "The TypeScript backend toolkit." |
| 3 | 5.85 – 12.0 | Typed end to end | `api.ts` types itself in; the pointer hovers `id` and `const id: string` appears. `client.ts`: `client.users.` completes to `get`, `user.` completes to `email`. "Typed end to end." "Define a route once. The client is typed from it." |
| 4 | 11.8 – 17.45 | Durable workflows | `fulfil-order` runs on process A. It is killed in `print-label` (red flash, shake, `exit code 1`). Process B claims the run, skips the finished steps, reruns `print-label`, completes. "Durable workflows." → "Kill it mid-run." → "It picks up where it died." |
| 5 | 17.2 – 22.85 | Toolkit | Module tiles (names only, ending in "and more") fly in from depth. "Routes. Queues. Workflows." "An ORM, cache, cron, pub/sub and more. One import path each." Then `import { Queue } from "semola/queue";` lights the queue tile and dims the rest: "Import what you use. The rest never loads." |
| 6 | 22.6 – 26.7 | End card | Logo, "Semola", "The TypeScript backend toolkit", `$ bun add semola`, "semo.la". Settled by 23.6, then holds still for 3.1 s. |
