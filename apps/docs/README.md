# semo.la

The website for [Semola](https://github.com/leonardodipace/semola): a static Astro site deployed to Cloudflare. It lives next to the library so the reference docs, the code samples and the numbers on the page come from the same repository.

## Run it

Bun is the only runtime the site needs. Redis and Postgres are needed only for the sample tests and `bun run record` (`docker run -d -p 6379:6379 redis:8-alpine` and `docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17-alpine`; override with `REDIS_URL` and `POSTGRES_URL`, except in the `examples/start` samples, which connect to `localhost:6379` exactly as the Get started page shows).

```sh
bun install
bun run build      # read the pinned release's date from npm, build, index the pages for search
bun run preview    # serve dist/ on http://localhost:4321 (without the _headers rules)
bun run dev        # Astro dev server
bun run check      # type-check samples, scripts, pages and components (no network)
bun run test       # run every sample's tests
```

## What the build reads

The build is one npm fetch, `astro build` and a Pagefind index of the output. It reads, and never rewrites, the recorded files in `src/data`.

- `src/lib/npm.ts` takes the version from the pinned `semola` in `node_modules` and reads its publish date and provenance from the npm registry. A failed request, or a pin that is not on the registry yet, fails the build. Release notes are not copied: the site links to GitHub Releases.
- `src/lib/site.ts` reads `node_modules/semola/package.json` and fails if the module list on the site no longer matches the package's `exports`, if `dependencies` is not empty, or if the license is no longer MIT.
- TypeScript is pinned to 5.9.3 here, while the library builds with TypeScript 7. Twoslash hovers and `build-artifacts.ts` are built on the TypeScript 5 compiler API, so samples are checked and hovers rendered with 5.9.3.

## Code samples

Every sample the site authors is a region of a file under `examples/`:

```ts
// #region route
...
// #endregion
```

Pages read them with `sample(file, region)` from `src/lib/samples.ts`, so a sample cannot exist without a file that `tsc` and `bun test` check. The samples run against the `semola` release pinned in `apps/docs/package.json` from npm, not the library source in this repository, so a library change reaches the site once it is released and the pin is bumped. CI type-checks and runs them against that pin (`bun run check`, `bun run test`, with Redis and Postgres); run both before bumping it.

The reference pages at `/docs/<module>` render the library's own `docs/*.md` unchanged. Their code is maintained with the library, not compiled by this site.

## Recorded facts

Numbers and terminal output on the site are recorded by hand and committed. `bun run record` (needs Redis) rewrites all of them against the installed `semola`:

| Data | Script |
| --- | --- |
| Source lines per module (`src/data/source.json`) | `scripts/measure-source.ts` |
| Compile error, completions and OpenAPI output from `examples/hero/` (`src/data/artifacts.json`) | `scripts/build-artifacts.ts` |
| Terminal output (`src/data/transcripts.json`) | `scripts/capture-transcripts.ts` |
| Bundle size per module (`src/data/bundles.json`) | `scripts/measure-bundles.ts` |
| Install footprint (`src/data/footprint.json`) | `scripts/measure-footprint.ts`, installs ~300 packages into a temp folder |

Each file starts with `recordedAt` and `semola`: when it was recorded and against which release. Re-record after bumping the pin and review the diff.

## Layout

```
src/pages        routes; /docs/[...slug] renders ../docs/*.md
src/components   Nav, Footer, CodeBlock, Terminal, Footprint, the demos (DemoFrame and *Demo)
src/layouts      Base (head, SEO, JSON-LD), Docs, Module
src/styles       tokens.css (OKLCH, type, space), global.css, code.css, prose.css
src/scripts      site.ts (theme, copy, search loader, tabs, shortcuts), twoslash.ts (type hovers)
src/data         recorded JSON, written by `bun run record`; do not edit by hand
examples         compiled, tested sample sources
scripts          record (measure-*, build-artifacts, capture-transcripts), search-index
public           _headers, _redirects, icons, manifest, og.png (the share image)
```

## Deploy

Cloudflare Workers Builds deploys the `semola` Worker (semo.la) on every push to `main` and uploads a preview for other branches. `wrangler.jsonc` serves `dist/` as static assets. Build settings:

| Setting | Value |
| --- | --- |
| Path | `/apps/docs` |
| Build command | `bun run build` |
| Deploy command | `npx wrangler deploy` |
| Preview command | `npx wrangler preview` |
| Build variable | `BUN_VERSION=1.4.5`, the version the CI website job uses |
