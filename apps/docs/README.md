# semo.la

The website for [Semola](https://github.com/leonardodipace/semola): a static [Astro](https://astro.build) site built on [Starlight](https://starlight.astro.build) and deployed to Cloudflare.

From the repository root:

```sh
bun install
bun run docs:dev
bun run docs:build
bun run docs:preview
```

## Where things are

- `../../docs/*.md`: the reference pages, served at `/docs/<name>`. Their order is the `sidebar` in `astro.config.mjs`.
- `src/pages`: the home page, the module pages, `/why` and `/manifesto`.
- `src/components`: the home page sections, the animated demos (`DemoFrame` and `*Demo`) and the Starlight overrides listed in `astro.config.mjs`.
- `src/styles`: `tokens.css` holds the colors and sizes, `docs.css` maps them onto Starlight, `code.css` styles code blocks.
- `ec.config.mjs`: code blocks. TypeScript samples marked `twoslash` are type-checked during the build, against the `semola` version in `package.json`. A type error fails the build. Samples import stand-ins such as `./db.js` from this file.

## Deploy

Cloudflare Workers Builds deploys the `semola` Worker on every push to `main` and uploads a preview for other branches.
