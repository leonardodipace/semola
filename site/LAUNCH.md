# Launch

Everything here needs credentials or decisions only the owner has. The site builds and passes QA without any of it.

## 1. Before deploying

- [ ] **Add a LICENSE file to the repository.** `package.json` says MIT and the site says MIT, but there is no LICENSE file, so GitHub shows "No license". The footer links to the MIT text until then.
- [x] **Retire `apps/docs`.** Removed in the same change that added this site. Old Markdown and sitemap URLs redirect (see `public/_redirects`).
- [ ] **Update or disconnect Cloudflare Workers Builds for the old `semola` Worker.** It still builds from `apps/docs`, which no longer exists, so its check fails on every commit. Either point it at `site/` or disconnect Git from it.
- [ ] Merge `site/` and `.github/workflows/site.yml` to `main`.

### Library changes the review asked for (optional, not blockers)

The engineer critiques (`qa/critiques/engineer-iter1.md` and `engineer-iter2.md`) found these in the library itself. The site now states each one as a limit, so none blocks launch. Fixing one means updating or removing its card.

- `semola/api` sends undeclared keys when a row was already narrowed to the response type, because output is checked but not stripped. Stripping by default would make the home page's type-safety claim true at runtime too.
- A response that fails its own schema is a 400. A 500 with the detail logged would keep server bugs out of client-error metrics.
- A queue job or workflow step that crashes the process is redelivered forever. A `maxDeliveries` option would end the loop.
- Redis Cluster is not supported. Confirm it, or add hash tags to the queue keys.
- A process that only enqueues still starts workers. Document `concurrency: 0` as producer-only, or add an option for it.
- Add `"engines": { "node": ">=22.18" }` to `package.json`, add a `SECURITY.md`, and consider publishing source maps.
- **Add a `LICENSE` file with a copyright line, and list it in `files`.** `package.json` declares MIT, but neither the repository nor the npm tarball carries the notice MIT requires. The site says so on /why, on home and in the footer. Once the file exists, point `SITE.license` in `src/lib/site.ts` at it and simplify those sentences.
- Emit real `.d.cts` declarations. Today they are type-only re-exports, so TypeScript projects that compile to CommonJS get `TS1362` on every value import. Getting started tells Node users to use ESM until this is fixed.
- Add a step timeout to `semola/workflow`. A step that never settles keeps its lease and slot, and `cancel()` does not stop it.
- Let `ApiClient` take the route types alone, through `import type` plus a path map or the OpenAPI document. Today it imports the server module, so it cannot go into a browser bundle.
- Parse `date()` fields in client responses, or type them as `string`.
- Make `getOpenApiSpec()` skip, or name, the route whose schema cannot be converted, instead of throwing for the whole document.
- Fix the docs line in `docs/workflow.md` that still says "N Bun processes".

Added after `engineer-iter3.md`:

- **Back off after a capacity rejection in the workflow poll loop.** When every slot is taken and more runs are due, each free poller claims a run, finds no slot and claims the next with no pause. The review measured about 13,000 Redis commands a second from one process, against about 60 when idle. Waiting `pollInterval` after a rejection, or checking capacity before taking the lease, fixes it. The site states this as a limit without a number, because the figure comes from the review's probe, not from the build.
- **Add a poll-error hook (`onPollError`) to queue and workflow workers, or log the first failure and each recovery.** With a wrong `REDIS_URL`, workers retry silently and nothing is logged.
- **Pass `development: false` (or an `error` handler) to `Bun.serve` in `serve()`.** Without `NODE_ENV=production`, an uncaught error returns Bun's HTML page with the message and stack. Node returns a plain 500.
- Support async schema validation, or answer it with a clear 500 at route definition time, not on every request.
- Add an upsert (`ON CONFLICT`) to `semola/orm`, and a unique-violation error class, so idempotent writes do not need raw SQL.
- Support `ON DELETE` / `ON UPDATE` actions in migrations.
- Make `semola/i18n` usable per request: a `translate(locale, key, params)` overload, or a cheap `forLocale()` view.
- Document `concurrency: 0` as producer-only for queue and workflow (it works today, per the review's probe).
- Publish any load number for queue and workflow. Until then the home page says there are none.

Added after `engineer-iter4.md`:

- **Warn when a SQLite migration rebuilds a table.** A change to a column's type, nullability or default emits `CREATE TABLE …__semola_tmp` from the ORM's snapshot, which silently drops hand-written `ON DELETE` clauses and expression indexes. Write a `-- warning: recreates table X from the schema` line into `up.sql`, and support `onDelete`/`onUpdate` in `references()`.
- Library docs the site renders under /docs (change in `docs/*.md`):
  - `docs/workflow.md:6` says "crashed or stalled runs" are picked up after `lockTTL`. A step hung on an await keeps its heartbeat, so it is never picked up. Suggested: "crashed runs, or runs that block the event loop past their lease".
  - `docs/queue.md:20`, `:162` and `:194` say `stop()` drains active or in-flight work. It waits for running handlers, up to `timeout`, without aborting their signals; a claimed job that had not started returns after `visibilityTimeoutMs`. (The workflow `stop()` does abort step signals, so the two modules behave differently under one name.)
  - `docs/orm.md:472` should say that SQLite rebuilds drop hand-written SQL, and list what stays in place: adding a column with a constant default, or a nullable column with no default; dropping a column; renames; and index changes. Adding or dropping a unique or primary-key column always rebuilds, and so does a SQL-expression default (`orm/migrations/dialect/sqlite.ts:40-80`).
  - `docs/api.md:413,420` "deploy it as a Worker": handlers cannot see `env` or `ctx`.
  - `docs/queue.md:51,196` and `docs/workflow.md:11,554-559` write keys as `queue:{name}:jobs` and `workflow:{name}:…`. In Redis, braces mean a Cluster hash tag, which Semola does not use. Write `<name>`. `search.json` is built from these files, so it repeats the braces.
  - `docs/workflow.md:494` (the `stop()` section) has no upgrade guidance. Suggested: "To upgrade Semola with runs in flight, register the workflow under a new name in the upgraded deploy and keep the old name registered only in a worker pinned to the old version. Any process that registers a name, on any version, can claim its runs."

Added after `engineer-iter5.md`:

- Let a migration opt out of its transaction (for example a `-- semola:no-transaction` first line), so `CREATE INDEX CONCURRENTLY` can live in `up.sql`, and say in `docs/orm.md` that migrations are transactional. The ORM page now tells readers to run it outside the runner.
- Validate and document `concurrency: 0` for producer-only processes, then add "Pass `concurrency: 0` in processes that only enqueue or start runs" to /modules/queue, /modules/workflow and the `trial.ts` sample.

Added after `engineer-iter7.md`:

- Give `workflow.stop()` a deadline, for example `stop({ timeoutMs })`, that gives up and leaves the lease to expire. Today a step that ignores its signal, or a slow compensation, blocks shutdown until the platform kills the process. The step timeout above would cover most of this.
- Queue `stop()` also waits for `onSuccess`, `onRetry` and `onError` hooks, so shutdown can take longer than `timeout`. Say so in `docs/queue.md` next to the `stop()` fixes above.

Added after `engineer-iter10.md`:

- A SQLite rebuild fails when a view reads the table (`error in view …: no such table`), because SQLite re-checks views at the rename. The migration rolls back, so nothing is lost. The rebuild could save the table's views (`SELECT sql FROM sqlite_master WHERE type = 'view'`), drop them first and re-create them after, or at least write a warning line. The ORM page tells readers to drop views by hand meanwhile.
- `dbDefault(null)` on a NOT NULL column (only reachable through a cast) emits `ADD COLUMN … NOT NULL DEFAULT NULL`, which SQLite rejects. `diff.ts` could treat a `NULL` default on a NOT NULL column like no default.
- `splitStatements` (`migrations/sql.ts:437`) splits inside `CREATE TRIGGER … BEGIN … END` (SQLite) and `BEGIN ATOMIC … END` (Postgres), so neither can be written in a migration. Track `BEGIN`/`END` depth after `CREATE TRIGGER` or `BEGIN ATOMIC`. A trigger on another table that mentions the rebuilt table also makes a SQLite rebuild fail, like a view, and `down.sql` rebuilds the same way. Any rebuild warning belongs in both files. (Added after `engineer-iter11.md`.)
- Added after `engineer-iter12.md`: a `migrations create --empty` command, so hand-written SQL gets a migration of its own. The SQLite rebuild could drop and re-create the views and triggers that refer to the table itself, with `IF EXISTS`. `docs/orm.md` should say that a generated migration may be edited before it is applied. Until then, the ORM page tells readers to drop them by hand and re-create triggers after every migrate or rollback.
- Generated `up.sql` never writes `CREATE INDEX IF NOT EXISTS`, so an index built beforehand with `CONCURRENTLY` makes the next migration fail. The no-transaction opt-out above would remove the need for the workaround the ORM page gives.

## 2. Cloudflare

The site is static: `dist/` plus `_headers` and `_redirects`. `wrangler.jsonc` deploys it as Workers static assets (no Worker code runs).

**One-time setup**

1. Cloudflare dashboard → My Profile → API Tokens → Create Token → template "Edit Cloudflare Workers". Scope it to the account that owns semo.la.
2. GitHub → repository Settings → Secrets and variables → Actions, add:
   - `CLOUDFLARE_API_TOKEN`: the token from step 1
   - `CLOUDFLARE_ACCOUNT_ID`: from the Cloudflare dashboard sidebar
3. First deploy, from your machine or by pushing to `main`:

   ```sh
   cd site
   bun install
   bun run build
   bunx wrangler@4.174.0 deploy
   ```

   This creates the `semola-site` Worker and prints a `*.workers.dev` URL. Check it before attaching the domain.

**After that,** every push to `main` that touches `site/` or `docs/` deploys through `.github/workflows/site.yml`. The same workflow rebuilds daily at 06:17 UTC so stars, the latest version and the changelog stay current.

Expect the daily build to fail after each semola release until `site/package.json` is bumped to the new version. That is deliberate: it stops the site from showing samples written against an older API. Bump, run `bun run transcripts`, review the diff, push.

## 3. DNS for semo.la

If the domain is already a zone in the same Cloudflare account:

1. Workers & Pages → `semola-site` → Settings → Domains & Routes → Add → Custom domain → `semo.la`. Cloudflare creates the DNS record and the certificate.
2. Add `www.semo.la` the same way, then a redirect rule: `www.semo.la/*` → `https://semo.la/${1}`, 301.
3. SSL/TLS → Edge Certificates: "Always Use HTTPS" on. HSTS is already sent by `_headers`.

If the registrar is elsewhere, first add `semo.la` as a zone in Cloudflare (Add a site → Free plan) and change the nameservers at the registrar to the two Cloudflare gives you. Propagation is usually under an hour. Then follow the steps above.

If the old docs are currently served from semo.la, attaching the custom domain moves traffic in one step. The URLs are the same, so links keep working.

## 4. Analytics

The site loads Plausible only when the hostname is `semo.la`, so previews and local runs send nothing.

1. Add `semo.la` in Plausible (or a self-hosted Plausible-compatible endpoint; change the script URL in `src/layouts/Base.astro`).
2. Add these custom-event goals:

| Goal | Fired when |
| --- | --- |
| `Install Copied` | The install command is copied (button or the `c` shortcut); prop `placement` |
| `Get Started Clicked` | A "Get started" button is clicked; prop `placement` |
| `Quickstart Reached` | `/docs/getting-started` loads |
| `Next From Quickstart` | A "where to go next" link on the quickstart is clicked; prop `target` |
| `Docs Entered` | First reference page in a session |
| `GitHub Clicked` | Any GitHub link in nav, hero, caveats or footer; prop `placement` |
| `Search Opened` | The search dialog opens |
| `Search No Results` | A query returns nothing; the query itself is not sent |
| `404` | The 404 page loads; props `path`, `referrer` |

3. Funnel: home → `Install Copied` or `Quickstart Reached` → `Docs Entered`.

## 5. Search engines

- Google Search Console → add the `semo.la` domain property (DNS TXT record in Cloudflare) → Sitemaps → `https://semo.la/sitemap-index.xml`.
- Bing Webmaster Tools → import from Search Console.

## 6. Launch posts

Post from the maintainer's account. Reply to every comment in the first few hours. Do not ask anyone to upvote.

### Show HN

**Title:** Show HN: Semola – a TypeScript backend toolkit with no dependencies

**Text:**

> I've been building Semola since December 2025. It's one npm package with typed HTTP routes (OpenAPI 3.1 and a typed client from the same route definition), a Redis job queue, durable workflows on Redis, and a SQL ORM for SQLite and Postgres, plus smaller modules for cache, pub/sub, cron, i18n, logging and OpenTelemetry. It has no runtime dependencies.
>
> The reason: the stack I kept assembling (Hono, @hono/zod-openapi, Zod, BullMQ, Drizzle, Inngest) installs 331 packages and 137 MB. Without the workflow engine it's still 24 packages. Semola is one package and 0.58 MB. The method and the per-library breakdown are on https://semo.la/why.
>
> Each module is its own import (`semola/queue`, `semola/orm`, …), so you only bundle what you use. The queue is 2.5 KB gzipped.
>
> What it doesn't do: no dashboard for jobs or workflows, no MySQL, no workflow versioning API, and it's pre-1.0, so minor versions can still change APIs. Queue jobs and workflow steps run at least once, so handlers need to be idempotent. Each module page lists its limits.
>
> It's Bun-first and the API, ORM, queue and workflow modules also run on Node 22.18+. I'd like to hear where it breaks for you.
>
> Site: https://semo.la · Code: https://github.com/leonardodipace/semola

### X / Bluesky (thread)

1. Semola is a TypeScript backend toolkit in one npm package with no runtime dependencies: typed routes + OpenAPI, a Redis queue, durable workflows, and a SQL ORM. https://semo.la
2. Hono + zod-openapi + Zod + BullMQ + Drizzle + Inngest installs 331 packages. Semola installs 1. Measured, with the method next to the number: https://semo.la/why#footprint
3. Define a route once. The handler, the OpenAPI document and the typed client all read from it. Return a field the response schema doesn't declare and it fails to compile: https://semo.la/modules/api#leaks
4. Workflows save each step in Redis. Kill the process mid-run and another one picks it up at the step that didn't finish. The output on the page is from a real run: https://semo.la/modules/workflow
5. It's pre-1.0 and there's no dashboard yet. Every module page has a Limits section. Feedback welcome: https://github.com/leonardodipace/semola

### r/typescript

**Title:** Semola: typed routes, OpenAPI and a client from one route definition, plus a queue, workflows and an ORM, with zero dependencies

> I maintain Semola, a backend toolkit for TypeScript. The part this sub might care about most: a route declares its request and response schemas once, and the handler's types, the OpenAPI 3.1 document and the fetch client all come from that definition, with no code generator. If a handler returns a field the response schema doesn't declare, it's a compile error (the page shows the real TS2345 output from the TypeScript 5.9 language service).
>
> Validation goes through Standard Schema, so Zod, Valibot and ArkType work alongside the built-in validators (Zod 4, ArkType or the built-in schema for the OpenAPI document).
>
> Known rough edges: middleware arrays need `as const` to keep their context types, and hover types show `InferObjectOutput<…>` rather than the expanded object.
>
> https://semo.la/modules/api. Happy to answer questions about the type plumbing.

### r/node

**Title:** A Redis job queue and durable workflows for Node and Bun, in a package with no dependencies

> Semola's queue and workflow modules run on Node 22.18+ as well as Bun (checked in CI on Node 22.18). They take ioredis, node-redis or Valkey GLIDE through small adapters, or `Bun.RedisClient` directly.
>
> Queue: retries with backoff, per-job timeouts that abort an `AbortSignal`, and jobs held by a dead worker go back on the list once their claim expires. At-least-once.
>
> Workflows: each step's result is saved in Redis; after a crash another process replays the function and skips finished steps. Steps can register compensation, and `sleep()` can wait for days without holding a worker.
>
> No dashboard yet, no delayed jobs in the queue, and it's pre-1.0. Details and limits: https://semo.la/modules/queue and https://semo.la/modules/workflow
