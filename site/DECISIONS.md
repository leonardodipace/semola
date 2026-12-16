# Decisions

One line of reasoning each. Newest at the bottom of each section.

## Product facts

- **Code beats the brief on the ORM.** The brief says the ORM needs Bun; 0.6.11 runs it on Node 22.18+ via `node:sqlite`, `pg` and `postgres.js`. Verified on Node 26 in `examples/node/`. The site says Bun and Node.
- **No throughput benchmarks.** The repo README has req/s numbers I could not reproduce in this environment; publishing them would break the "every claim links to proof" rule.
- **Headline numbers are measured by scripts in this folder** (`scripts/measure-footprint.ts`, `scripts/measure-bundles.ts`), saved to `src/data/*.json` with date and method, and the method is printed next to each number on the site.
- **Footprint comparison includes the per-package breakdown,** so nobody can say the 331 is padded by Inngest without the page already saying so.

## Project layout

- **The site lives in `site/` at the repo root, with its own `package.json` and lockfile.** It installs `semola` from npm like any user would, so samples are checked against the published package, not unreleased source.
- **`site/` is excluded from the library's Biome run** (`!!**/site` in `biome.json`) so the library's lint rules (explicit member accessibility, etc.) do not apply to Astro components. The site has its own `tsc` check.
- **The build warns if the installed `semola` is not the latest npm release** (a warning annotation on GitHub Actions). A new release should not block unrelated docs fixes or the daily deploy; set `REQUIRE_LATEST_SEMOLA=1` to make it a failure.
- **Deliverables (strategy, research, design, QA) live in `site/` too,** so the repo root stays the library.
- **No commits.** The repo rules say not to commit unless asked; everything is left in the working tree of this branch.

## Information architecture

- **Modules: an overview page plus four deep pages (API, Queue, Workflow, ORM).** Those four map to distinct search clusters and have demos worth a full page; the other thirteen modules get a precise section each on `/modules` and hand off to their reference page. Seventeen thin pages would be worse for readers and for search.
- **The full reference is rendered on this site at `/docs/<module>` from the repo's `docs/*.md`.** Those URLs are already printed in the README and on npm; keeping them alive matters more than visual novelty. The quickstart at `/docs/getting-started` is new, written for this site, and built from compiled samples.
- **Reference pages keep the repo's own code samples.** They are the library's documentation, maintained with the library; the "compiled in CI" rule applies to every sample this site authors (home, modules, why, quickstart, manifesto). Stated in the README so nobody is misled.
- **One comparison page (`/why`), no per-competitor pages yet.** Not enough real migration stories to make them honest.
- **The essay lives at `/manifesto`** titled "Why one package". One post does not justify a blog index.

## Stack and hosting

- **Astro 7, static output, no UI framework.** Every page is HTML at build time; the few interactions (tabs, copy, search, theme, menu) are small vanilla modules. Nothing on the site needs React's runtime.
- **Hosting: Cloudflare (owner's choice).** Static `dist/` deploys to Workers static assets (`wrangler.jsonc`) or Pages unchanged. `_headers` sets immutable caching for hashed assets and security headers; `404.html` is served by `not_found_handling: "404-page"`.
- **Analytics: Plausible-compatible script, loaded only on the production host.** Cookie-free, so no banner. Cloudflare Web Analytics was considered and rejected because it cannot record custom funnel events.
- **Syntax highlighting: Shiki at build time with a CSS-variables theme.** One HTML output, two palettes (dark and light) designed in `src/styles/code.css`. Zero client JS.
- **Hero artifacts are produced by the TypeScript compiler at build time**: the leak error, the client completions and the hover type come from the language service against `examples/hero/`, not from hand-typed strings.
- **Fonts: Inter (variable, optical size axis) and JetBrains Mono,** both OFL, self-hosted, subset to printable ASCII plus the Latin-1 letters and typographic marks the copy uses (Inter 73 → 49 KB), and hashed by Vite so they can be cached for a year. Inter's `opsz` axis gives a true display cut at large sizes; JetBrains Mono reads well at 13px in code blocks.
- **Only Bun is installed for this project (owner's instruction).** Deno and wrangler/workerd were tried once to check the API module on those runtimes, then uninstalled with their caches. The site therefore marks Deno and Cloudflare Workers as "per the docs", not "checked". Node was already on the machine; the Node check (`examples/node/runtimes.ts`) stays because "Bun lock-in?" is a launch objection and it is the only proof.
- **Theme follows the system by default, toggle overrides and persists.** Dark is the designed-first theme; light has its own tuned palette rather than an inversion.

- **Metric-matched fallback fonts, one per platform monospace.** JetBrains Mono is monospaced, so scaling Consolas, Menlo or Courier New to its exact advance width makes the swap move nothing. A single shared fallback caused a measured layout shift of 0.28 on mobile.
- **JetBrains Mono is preloaded with `font-display: optional`.** Even with the metric-matched fallback, a late mono font re-wrapped prose lines that contain inline code and shifted a paragraph (CLS 0.05 on `/docs/queue` in one run out of four). Preloading 33 KB lets the font arrive in the first frame almost always, and `optional` means it never swaps in later. A first visit on a slow link keeps the fallback for that page.
- **Lighthouse in `bun run qa` is the median of five runs per page.** On this machine Total Blocking Time for one unchanged page ranged from 25 to 303 ms across consecutive runs. A/B builds without the scroll-driven code fades, without the container query and without `text-wrap: pretty` did not move it. The median is what Lighthouse's own variance guidance recommends. All runs are kept in `qa/report.json`, and the gate still requires 100 in every category.
- **`content-visibility: auto` on long sections below the fold.** Shiki output is a large DOM; skipping layout for off-screen sections took mobile Total Blocking Time from about 200 ms to under 30 ms.

## Brand

- **The logo is the project's existing one (owner's instruction).** `logo.png` at the repository root, the same file the README and the old docs app use, is the only source. `scripts/assets.ts` renders every size from it (nav and footer at 1x/2x/3x, favicon, touch icon, maskable app icons, the OG card), so replacing that one file rebrands the site. The kernel mark drawn in Phase 4 was removed.
- **The logo is never recolored or redrawn.**
- **The interface is monochrome (owner's review, Dec 14).** The first build used the logo's gold for buttons, the hero headline, tabs and glows. That read as a generic developer-tool template rather than the restrained product design the brief asked for. Now:
  - The UI uses cool greys (hue 265, almost no chroma). Primary buttons are a light neutral pill in dark mode and a dark one in light mode.
  - Gold (`--brand`, `oklch(0.86 0.13 88)`) marks measured data: footprint bars, status dots and chart marks. When gold appears in a chart, it means a number.
  - The one other use of gold is the brand mark: three grains of semolina, the ones resting in the 404 sieve (`Grains.astro`, 33 × 18 px, each grain with a darker edge so it reads as a grain and not a dot). It appears under the footer tagline, in the empty search state, in the 404 sieve itself and, from iteration 9, in the copy confirmation, where the pill lands first and then the three grains drop into place, 350 ms in all (static with reduced motion). A single gold dot was tried as an eyebrow bullet and removed in iteration 7: at 9 px it read as a status dot. Rule: gold is data, or the three-grain mark, and nothing else.
  - The hero is left-aligned at 64 px, weight 520, with no coloured or monospace word in the headline. The product shot (the route and its outputs) is framed like a screenshot.
  - The nav and the page share one container width (76 rem). Sections sit on one surface with hairline separators instead of alternating sunken bands.
  - The design tokens live in `src/styles/tokens.css`. Components refer to `--accent` (the neutral action colour) and `--accent-strong` (data gold), so the next change to the palette is a token edit. `--accent-text` was removed in iteration 10: it equalled `--text` in both themes, so every hover that set it changed nothing.
  - Links in running text have one style, set in `global.css`: text colour with a 35% underline that turns solid on hover. Pages do not restyle them.

## Copy

- **Card length exception.** The ORM migration cards (SQLite rebuilds, views and triggers, common DDL) may run to about 85 words, because each lists rules that cannot be cut without becoming wrong. Any other card over 65 needs a reason here. Decided in iteration 15.
- **No serial comma in lists of nouns or verb phrases** ("Hono, Zod, BullMQ, Drizzle and Inngest"; "replays the history, skips the finished steps and runs the rest"). Lists of independent clauses keep it. A list keeps it when its last item would otherwise attach to the one before. Decided in iteration 10, after the module summaries and the page prose used both styles.
- Limit cards follow mechanism, consequence, imperative remedy, in that order, under about 65 words and with sentences under about 30.

## SEO and machine-readable output

- **Open Graph images are rendered after the build from each page's own `og:title` and description** (`scripts/og.ts`, satori + resvg). Every page, including all 18 reference pages, gets a card without a hand-kept list.
- **`/llms.txt` plus raw Markdown at `/docs/<module>.md`.** Language models get the reference as the library wrote it, with the caveats (at-least-once, deterministic replay, no schema push) stated up front.
- **"MIT license" links to the license text, not a LICENSE file.** The repository has no LICENSE file; `package.json` declares MIT and the build fails if that changes. Adding a LICENSE file to the repo is listed in LAUNCH.md.
- **CSP allows inline scripts.** The theme script must run before first paint to avoid a flash, and JSON-LD is inline. Hashing them in `_headers` is a follow-up, not worth blocking launch.
- **The old docs app in `apps/docs` is removed.** This site replaces it at the same URLs (`/docs/<module>`), and old Markdown and sitemap URLs redirect. `site/qa/benchmark` compares the two.

## Video

- **No homepage video.** The story a video would tell (one `defineRoute` becoming a client, a spec and a test) is already on the page as real HTML: selectable, searchable, accessible, themable, and about 2 KB instead of 2 MB. A video would add weight to the LCP path and duplicate it. The ffmpeg pipeline is used for the QA video instead.
