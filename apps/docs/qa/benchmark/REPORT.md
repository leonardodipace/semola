# Old vs new Semola site: performance benchmark

Old: `apps/docs` (Next.js 16.4.5, Fumadocs 16.13, OpenNext for Cloudflare Workers).
New: `site/` (Astro 7.5.1, static files on Cloudflare Workers static assets).
Run on 2026-12-16.

![At a glance](charts/at-a-glance-dark.png)

Re-run everything, from `site/`: `bun qa/benchmark/run.ts --build` (drop `--build` to skip the clean builds). Prerequisite: run `bun install --linker hoisted` at the repo root once. The old site needs it to build on Windows; see Caveats.

## Setup

| | |
| --- | --- |
| Machine | AMD Ryzen AI 9 HX 370, 12 cores / 24 threads, 31 GB RAM, Windows 11 Pro (10.0.26300) |
| Browser | Chromium 160.0.8195.19 (Playwright 1.66, `channel: "chromium"`, new headless) |
| Lighthouse | 13.8.0, performance category, default simulated throttling |
| Tooling | Bun 1.4.5, wrangler 4.153.0 / workerd |
| Old server | `opennextjs-cloudflare build && opennextjs-cloudflare preview` (wrangler dev on workerd, port 8771). All four pages are prerendered and served from OpenNext's static-assets incremental cache (`x-opennext-cache: HIT`). |
| New server | `wrangler dev --compatibility-date 2026-10-26` on `site/wrangler.jsonc` (workerd static assets, port 8772). The date override is a CLI flag: the installed workerd only supports dates up to 2026-10-30 and the config says 2026-12-01. Static assets do not depend on it. |

### Page pairs

| Group | Old URL | New URL | Note |
| --- | --- | --- | --- |
| Home | `/` | `/` | Different designs; new home is shorter (7,697 px vs 9,598 px) but has twice the DOM nodes |
| Docs landing | `/docs` | `/docs` | Both render the library's `docs/index.md` |
| API reference (long) | `/docs/api` | `/docs/api` | Both render `docs/api.md`; 11,649 px vs 13,449 px tall |
| Getting started | `/docs/getting-started` | `/docs/getting-started` | **Not the same content.** Old renders the 693-byte `docs/getting-started.md` (one screen, 900 px); new is a hand-written guide 3.5x longer (3,188 px, 7,476 DOM nodes vs 422) |

### Method

- **Lighthouse:** mobile and desktop presets, 5 runs per page per site, median.
- **CPU:** CDP `Performance.getMetrics` in Chromium, cold context per run, 1366x900 viewport, at 4x CPU throttling and unthrottled. 5 runs, median. Phases:
  - *load:* navigation until `load`, network idle and 1.5 s settle. Heap read after a forced GC.
  - *idle:* 5 s with no input.
  - *scroll + hover:* mouse-wheel 200 px every 50 ms to the bottom, then the pointer moves onto the first 5 visible `<pre>` blocks, 300 ms each.
- **Payload:** CDP network events, cache disabled, unthrottled, 3 runs, median.
  - *Transferred* is `encodedDataLength`: wire bytes including headers.
  - *Uncompressed* is decoded body bytes.
  - Counted until network idle. A second snapshot is taken after scrolling to the bottom.
- **Server:**
  - TTFB: 5 warm-up requests, then 50 sequential requests per page, old and new interleaved. The time to response headers is measured with Bun `fetch`.
  - Throughput: a Bun load tester with 32 concurrent workers for 10 s. 3 trials per page, site order alternated, median trial.
- **Build:** one clean build each, wall clock. Deleted first:
  - old: `.next`, `.open-next`, `.source` and `.wrangler`;
  - new: `dist`, `.astro` and `node_modules/.astro`.
  - Dependencies are the direct `dependencies` of each package.json, plus the transitive closure from each `bun.lock`: dependencies plus required peers, with optional and platform packages left out.
- **Fairness:**
  - Every measurement batch waited for the same condition as `qa/wip/when-quiet.sh`: no foreign `bun test` / `tools/run.ts` / `busy.js` runner, and CPU under 25% for 30 s.
  - Old and new alternated, and which one went first switched every round. Nothing ran in parallel.
- **Outlier rule:** a run is discarded and repeated only if a foreign test runner is seen right after it.
  - No run hit that rule, so none was discarded.
  - Machine-wide CPU during runs peaked at 18% (Lighthouse) and 12% (CPU runs), including Chromium itself.
  - Otherwise medians absorb noise. Example: the old home's mobile scores were 80, 94, 94, 94, 94, so the median is 94.

## Results

Medians. "Change" is new relative to old; **bold** marks where the new site is worse. Full per-page tables are in [summary.md](summary.md), with more rows (desktop LCP, unthrottled CPU, uncompressed HTML and more), and raw runs are in [results.json](results.json).

### Home

| Metric | Old | New | Change |
| --- | ---: | ---: | --- |
| Lighthouse mobile score | 94 | 100 | +6 pts |
| LCP (mobile) | 3.03 s | 1.02 s | 3.0× faster |
| FCP / Speed Index (mobile) | 1.38 s / 1.38 s | 1.02 s / 1.02 s | 1.4× faster |
| TBT (mobile) | 72 ms | 1 ms | −71 ms |
| CLS (mobile) | 0 | 0 | same |
| Lighthouse desktop score / LCP | 100 / 709 ms | 100 / 279 ms | 2.5× faster LCP |
| JS transferred / uncompressed | 385 KB / 1.17 MB | 7.5 KB / 12.9 KB | −98% / −99% |
| CSS files / HTML / fonts transferred | 22.6 / 56.0 / 67.0 KB | 0 / 48.2 / 81.7 KB | CSS inlined; HTML −14%; **fonts +22%** |
| Total transferred / requests | 687 KB / 37 | 140 KB / 7 | 4.9× less / 5.3× fewer |
| Script time at load, 4× CPU | 381 ms | 18 ms | 20.9× less |
| Main-thread task time at load, 4× CPU | 1.95 s | 481 ms | 4.1× less |
| Main-thread work while idle 5 s, 4× CPU | 219 ms | 2 ms | old keeps running timers or animation |
| Task time, scroll + hover, 4× CPU | 2.90 s | 1.03 s | 2.8× less |
| JS heap after load | 6.3 MB | 1.1 MB | 5.6× smaller |
| TTFB (local) | 18.4 ms | 3.9 ms | 4.7× faster |
| Throughput (local) | 50 req/s | 173 req/s | 3.5× more |

### Docs landing

| Metric | Old | New | Change |
| --- | ---: | ---: | --- |
| Lighthouse mobile score | 100 | 100 | same |
| LCP (mobile) | 1.25 s | 760 ms | 1.6× faster |
| TBT (mobile) | 16 ms | 7 ms | −9 ms |
| CLS (mobile) | 0 | 0 | same |
| Lighthouse desktop score / LCP | 100 / 363 ms | 100 / 232 ms | 1.6× faster LCP |
| JS transferred / uncompressed | 385 KB / 1.17 MB | 4.9 KB / 10.4 KB | −99% / −99% |
| HTML / fonts transferred | 15.2 / 67.0 KB | 22.0 / 81.7 KB | **HTML +45%** (inlined CSS); **fonts +22%** |
| Total transferred / requests | 768 KB / 52 | 111 KB / 5 | 6.9× less / 10.4× fewer |
| Script time at load, 4× CPU | 346 ms | 18 ms | 18.8× less |
| Main-thread task time at load, 4× CPU | 1.13 s | 319 ms | 3.5× less |
| Task time, scroll + hover, 4× CPU | 346 ms | 135 ms | 2.6× less |
| JS heap after load | 6.1 MB | 1.1 MB | 5.4× smaller |
| TTFB (local) | 7.3 ms | 3.9 ms | 1.9× faster |
| Throughput (local) | 244 req/s | 324 req/s | 1.3× more |

### API reference (long page)

| Metric | Old | New | Change |
| --- | ---: | ---: | --- |
| Lighthouse mobile score | 100 | 100 | same |
| LCP (mobile) | 1.25 s | 817 ms | 1.5× faster |
| TBT (mobile) | 33 ms | 38 ms | **+6 ms (worse, within run-to-run noise)** |
| CLS (mobile) | 0 | 0 | same |
| Lighthouse desktop score / LCP | 100 / 366 ms | 100 / 263 ms | 1.4× faster LCP |
| JS transferred / uncompressed | 385 KB / 1.17 MB | 4.9 KB / 10.4 KB | −99% / −99% |
| HTML / fonts transferred | 33.0 / 67.0 KB | 35.1 / 81.7 KB | **HTML +6%**; **fonts +22%** |
| Total transferred / requests | 786 KB / 52 | 124 KB / 5 | 6.3× less / 10.4× fewer |
| Script time at load, 4× CPU | 396 ms | 21 ms | 19.1× less |
| Main-thread task time at load, 4× CPU | 1.53 s | 472 ms | 3.2× less |
| Task time, scroll + hover, 4× CPU | 3.58 s | 1.47 s | 2.4× less (new page is 15% taller) |
| JS heap after load | 6.7 MB | 1.1 MB | 5.8× smaller |
| TTFB (local) | 10.1 ms | 4.0 ms | 2.5× faster |
| Throughput (local) | 99 req/s | 255 req/s | 2.6× more |

### Getting started (different content, see above)

| Metric | Old | New | Change |
| --- | ---: | ---: | --- |
| Lighthouse mobile score | 100 | 100 | same |
| LCP (mobile) | 1.10 s | 802 ms | 1.4× faster |
| TBT (mobile) | 22 ms | 7 ms | −16 ms |
| CLS (mobile) | 0 | 0 | same |
| Lighthouse desktop score / LCP | 100 / 326 ms | 100 / 232 ms | 1.4× faster LCP |
| JS transferred / uncompressed | 385 KB / 1.17 MB | 7.5 KB / 12.9 KB | −98% / −99% |
| HTML / fonts transferred | 13.7 / 67.0 KB | 40.1 / 81.7 KB | **HTML +193%** (much longer page); **fonts +22%** |
| Total transferred / requests | 766 KB / 52 | 132 KB / 7 | 5.8× less / 7.4× fewer |
| Script time at load, 4× CPU | 349 ms | 17 ms | 20.3× less |
| Main-thread task time at load, 4× CPU | 1.07 s | 384 ms | 2.8× less |
| Task time, scroll + hover, 4× CPU | 17 ms | 261 ms | **15.5× more**: old page cannot scroll (one screen), new is 3.5 screens |
| JS heap after load | 6.1 MB | 1.1 MB | 5.4× smaller |
| TTFB (local) | 7.3 ms | 3.9 ms | 1.9× faster |
| Throughput (local) | 251 req/s | 221 req/s | **−12%** (new HTML is 3.5× bigger to compress per request) |

### Build and deploy

| Metric | Old | New | Change |
| --- | ---: | ---: | --- |
| Clean production build (wall clock) | 37.9 s | 25.1 s | 1.5× faster |
| Build output on disk | 85.5 MB, 2,199 files | 9.1 MB, 126 files | 9.4× smaller |
| Uploaded to Cloudflare | 1.7 MB assets + 29.8 MB Worker (5.6 MB gzip) | 9.1 MB assets, no Worker | 3.4× less in total; **static assets 5.4× more** (2 MB of prerendered OG images, CSS inlined in every page) |
| Direct production dependencies | 8 | 5 | 3 fewer |
| Transitive production packages | 485 | 178 | 2.7× fewer |

The old build is `fumadocs-mdx && opennextjs-cloudflare build`, which includes `next build`. The new build is `clear-content-cache && astro build && postbuild`, which includes rendering 43 OG images. That excludes `bun run data`: it fetches live GitHub and npm data, runs the TypeScript language service on the examples and is part of the full `bun run build`. The new site's 5 dependencies are build-time only; nothing runs on a server.

## Charts

Each chart has a `-dark.png` and `-light.png` version in `charts/`, rendered at 2x:

- `at-a-glance`
- `lighthouse-score`
- `lcp-tbt`
- `js-bytes`
- `bytes-requests`
- `cpu-throttled`
- `server`
- `build`

## Caveats

- **Local servers, not the Cloudflare edge.** Both sites ran under `wrangler dev` on workerd. Its local proxy hop and per-request gzip dominate the server numbers, so TTFB and req/s are only meaningful as a ratio between the two sites. At the edge, prerendered old pages are also served from cache, so the TTFB gap would likely shrink. Throughput is not a production capacity figure.
- **Compression:** workerd served gzip to Chromium. The edge would serve brotli or zstd, which would shrink both sites' transfer sizes by roughly similar proportions.
- **Lighthouse on localhost** uses simulated throttling with near-zero real latency. That is why the old docs pages already score 100. The score only separates the sites on the home page; LCP, TBT and bytes show the gap elsewhere.
- **Third parties:** the new site loads Plausible (about 1.3 KB gzip, deferred) only on `semo.la`, so it is not in these numbers. The old site loaded no third-party requests.
- **Old-site prefetching:** the old site's request counts include Next.js link prefetches (7 fetches on home, 22 on each docs page). A real browser makes them too, so they are counted.
- **Content differs** on home and getting started, so those pairs compare the two sites as shipped rather than identical pages. Scroll cost scales with page length; heights are listed above.
- **One build each:** build times are a single clean run each, so expect a few seconds of variance.
- **Old-site build workaround:** the root workspace was installed with `bun install --linker hoisted`. With the default isolated linker, `opennextjs-cloudflare build` fails on Windows: esbuild gets "Access is denied" reading the junction-linked `node_modules` it copied. The fix touches no repo files; `node_modules` is gitignored and `bun.lock` is unchanged.
- **The machine is shared** with another session running CPU-heavy tests. Every batch waited for quiet, but background noise cannot be ruled out entirely.

## Where the new site is worse

- **Fonts:** 81.7 KB vs 67.0 KB on every page (+22%).
- **HTML:** bigger on the docs pages, because CSS is inlined into every HTML file instead of a cached 22.6 KB stylesheet. Docs landing is +45% and API +6%. Getting started is +193%, but that page is also much longer. On repeat visits the old site's CSS would come from cache, and the new site re-downloads its inline CSS with each page.
- **Scroll cost on getting started:** it costs more, but only because the new page is 3.5 screens long and the old one does not scroll.
- **Local throughput on getting started:** 12% lower, for the same reason (bigger HTML to compress).
- **DOM size:** more DOM nodes on every page, for example 10,339 vs 5,078 on home. This comes from syntax-highlighted code and richer content. It does not show up as more layout time in these runs.
- **Static assets uploaded:** 9.1 MB vs 1.7 MB, but the old site also uploads a 29.8 MB Worker.
- **API reference mobile TBT:** 38 ms vs 33 ms. That is 6 ms, within noise: individual runs were 20 to 56 ms on the old site and 1 to 79 ms on the new one.

## What this means

- **The new site sends almost no JavaScript:** about 5 to 8 KB per page instead of 385 KB. On a phone-class CPU it spends about 20 ms running scripts at load instead of about 370 ms. That is the biggest difference, and it holds on every page.
- **Pages are 5 to 7 times lighter** and need 5 to 7 requests instead of 37 to 52. The main content appears about 1.4 to 3 times sooner on a simulated mobile connection, with the largest gain on the home page (3.0 s to 1.0 s).
- **Readers' devices do less work.** At load there is 3 to 4 times less main-thread work and a 5 to 6 times smaller memory footprint. The old home page also keeps doing work while the reader sits idle; the new one does not.
- **Docs pages already scored 100 on the old site** in this local test, so the score alone undersells the change. The gains show in load time, bytes and CPU.
- **The trade-offs are small:** slightly heavier fonts, and CSS inlined into every page instead of cached once.
- **Deploying is simpler:** no server code (the old one shipped a 30 MB Worker), builds are 1.5 times faster, and there are 2.7 times fewer production packages.

Note: the old site (`apps/docs`) was removed in the same change that added this report, so `run.ts` stops with a message on a current checkout. To run the comparison again, check out `main` from before that change. The results above are the recorded run.
