# semo.la

The website for [Semola](https://github.com/leonardodipace/semola): a static Astro site deployed to Cloudflare. It lives next to the library so the reference docs and the code samples come from the same repository.

## Run it

Bun is the only runtime the site needs.

```sh
bun install
bun run build      # build, then index the pages for search with Pagefind
bun run preview    # serve dist/ on http://localhost:4321 (without the _headers rules)
bun run dev        # Astro dev server
bun run check      # type-check pages, components and scripts
```

## What the build reads

The build downloads the fonts from Google once (Astro serves them from the site), runs `astro build` and indexes the output with Pagefind.

- `src/lib/site.ts` reads `node_modules/semola/package.json` for the version, and fails if the module list on the site no longer matches the package's `exports`, if `dependencies` is not empty, or if the license is no longer MIT.
- TypeScript is pinned to 5.9.3 here, while the library builds with TypeScript 7. Twoslash hovers are built on the TypeScript 5 compiler API, so samples are checked and hovers rendered with 5.9.3.

## Code samples

Samples are written in the page that shows them, as the slot of a `CodeBlock` marked `is:raw`, so the code needs no escaping:

```astro
<CodeBlock file="emails.ts" is:raw>
declare const sendWelcomeEmail: (to: string) => Promise<void>;
// ---cut---
import { Queue } from "semola/queue";
...
</CodeBlock>
```

Every TypeScript sample that imports `semola` is compiled by [Twoslash](https://twoslash.netlify.app) during the build, which fails on a type error. That is also where the type hovers come from. Lines above `// ---cut---` compile but are not shown. Samples import the app's own code, such as `./db.js`, from the stand-ins in `src/lib/twoslash.ts`. The hero route, its client and its test are in `src/lib/hero.ts` because the home page and `/modules/api` both show them, and the Get started quickstarts are in `src/lib/starters.ts` because `llms-full.txt` prints them too.

Samples compile against the `semola` release pinned in `apps/docs/package.json`, not the library source in this repository, so a library change reaches the site once it is released and the pin is bumped. Terminal output and the OpenAPI document are plain text in `src/lib/output.ts` and `src/lib/hero.ts`.

The reference pages at `/docs/<module>` render the library's own `docs/*.md` unchanged. Their code is maintained with the library, not compiled by this site.

## Layout

```
src/pages        routes; /docs/[...slug] renders ../docs/*.md
src/components   Nav, Footer, CodeBlock, Terminal, the demos (DemoFrame and *Demo)
src/layouts      Base (head, SEO, JSON-LD), Docs, Module
src/styles       tokens.css (OKLCH, type, space), global.css, code.css, prose.css
src/scripts      site.ts (theme, copy, search loader, tabs, shortcuts), twoslash.ts (type hovers)
public           _headers, icons, manifest, og.png (the share image)
```

## Deploy

Cloudflare Workers Builds deploys the `semola` Worker (semo.la) on every push to `main` and uploads a preview for other branches. `wrangler.jsonc` serves `dist/` as static assets. Build settings:

| Setting | Value |
| --- | --- |
| Path | `/apps/docs` |
| Build command | `bun run build` |
| Deploy command | `npx wrangler deploy` |
| Preview command | `npx wrangler preview` |
| Build variable | `BUN_VERSION=1.4.5` |
