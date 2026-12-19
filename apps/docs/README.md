# semo.la

The website for [Semola](https://github.com/leonardodipace/semola): a static Astro site deployed to Cloudflare. It lives next to the library so the reference docs, the code samples and the numbers on the page come from the same repository.

## Run it

Bun is the only runtime the site needs. Redis and Postgres are needed for the sample tests and transcripts (`docker run -d -p 6379:6379 redis:8-alpine` and `docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17-alpine`; override with `REDIS_URL` and `POSTGRES_URL`). The Node checks (`examples/node/`) run with Node 22.18 or later, in CI.

```sh
bun install
bun run build      # fetch live data, measure, compile artifacts, build, render OG images
bun run preview    # serve dist/ the way Cloudflare does, on http://localhost:4321
bun run dev        # Astro dev server (live data from the last build)
```

## What the build checks

The build fails instead of publishing something stale or false:

- `scripts/fetch-live.ts` reads stars, releases and the changelog from GitHub and the latest version from npm. A failed request stops the build on pushes and the daily run (locally and on pull requests it keeps the committed `src/data/live.json`). An installed `semola` that is not the latest release is a warning, or a failure with `REQUIRE_LATEST_SEMOLA=1`.
- `src/lib/site.ts` reads `node_modules/semola/package.json` and fails if the module list on the site no longer matches the package's `exports`, if `dependencies` is not empty, or if the license is no longer MIT.
- TypeScript is pinned to 5.9.3 here, while the library builds with TypeScript 7. Twoslash hovers and `build-artifacts.ts` are built on the TypeScript 5 compiler API, so samples are checked and hovers rendered with 5.9.3.
- `scripts/build-artifacts.ts` runs the TypeScript language service on `examples/hero/` to produce the compile error, completions and OpenAPI output the home and API pages show.

## Code samples

Every sample the site authors is a region of a file under `examples/`:

```ts
// #region route
...
// #endregion
```

Pages read them with `sample(file, region)` from `src/lib/samples.ts`, so a sample cannot exist without a file that `tsc` and `bun test` check. The samples run against the `semola` release pinned in `apps/docs/package.json` from npm, not the library source in this repository, so a library change reaches the site's checks once it is released and the pin is bumped. CI (`.github/workflows/site.yml`) runs:

| Step | Command |
| --- | --- |
| Type-check every sample and script | `bun run check` |
| Run every sample's tests (needs Redis and Postgres) | `bun test examples` |
| The quickstart on Node | `node --test examples/node/quickstart/api.test.ts` |
| Transcripts on the site match a fresh run | `bun run transcripts:check` |
| The modules the site says run on Node, on Node 22.18 | `node examples/node/runtimes.ts` |
| Build | `bun run build` |

The reference pages at `/docs/<module>` render the library's own `docs/*.md` unchanged. Their code is maintained with the library, not compiled by this site.

## Measured numbers

| Data | Script | When |
| --- | --- | --- |
| Install footprint (`src/data/footprint.json`) | `bun run measure` | By hand; installs ~330 packages into a temp folder |
| Bundle size per module (`src/data/bundles.json`) | `bun run measure` | By hand |
| Source lines per module (`src/data/source.json`) | `scripts/measure-source.ts` | Every build |
| Stars, releases, changelog, contributors (`src/data/live.json`) | `scripts/fetch-live.ts` | Every build |
| Terminal output on the site (`src/data/transcripts.json`) | `bun run transcripts` | By hand; checked in CI |

Each number is printed on the site with its date and method.

## Screenshots

```sh
bun run screenshots   # every page at 375/768/1280/1728 in both themes, into qa/screenshots
```

## Layout

```
src/pages        routes; /docs/[...slug] renders ../docs/*.md
src/components   Nav, Footer, Search, CodeBlock, Terminal, demos (LeakDemo, CrashDemo, Footprint)
src/layouts      Base (head, SEO, JSON-LD), Docs, Module
src/styles       tokens.css (OKLCH, type, space), global.css, code.css, prose.css
src/scripts      site.ts: the only client script (theme, copy, search, tabs, shortcuts, analytics)
src/data         generated JSON; do not edit by hand
examples         compiled, tested sample sources
scripts          build, measurement, OG, assets, screenshots
public           _headers, _redirects, icons, manifest
```

Brand assets come from `logo.png` at the repository root via `bun run assets`.

## Deploy

Cloudflare Workers Builds deploys the `semola` Worker (semo.la) on every push to `main` and uploads a preview for other branches. `wrangler.jsonc` serves `dist/` as static assets. Build settings:

| Setting | Value |
| --- | --- |
| Path | `/apps/docs` |
| Build command | `bun run build` |
| Deploy command | `npx wrangler deploy` |
| Preview command | `npx wrangler preview` |
| Build variable | `BUN_VERSION=1.4.5`, matching CI |
