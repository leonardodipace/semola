# Alternatives: what a developer assembles instead

The honest question is not "Semola vs X" but "Semola vs the six libraries I would otherwise wire together". Each row says when the alternative is the better call. Footprint numbers come from `src/data/footprint.json` (npm 11, `--omit=dev --ignore-scripts`, 2026-12-14).

## The assembled stack

| Job | Typical choice | Packages installed alone | What you get that Semola does not | What you give up |
| --- | --- | --- | --- | --- |
| HTTP routing | Hono, Express, Fastify, Elysia | Hono: 1 | Huge middleware ecosystems, battle-tested at scale, docs and answers everywhere | Types for request, response, client and spec come from separate add-ons |
| OpenAPI | @hono/zod-openapi, zod-to-openapi, tsoa | @hono/zod-openapi: 7 | Mature generators, more spec knobs | A second way to declare a route, or a generator step |
| Validation | Zod, Valibot, ArkType | Zod: 1 | Same: Semola accepts these through Standard Schema | Nothing, keep them |
| Queue | BullMQ | 16 | Dashboards (Bull Board), flows, rate limiting, years of production use | A separate worker type system; job data types are yours to keep in sync |
| ORM | Drizzle, Prisma, Kysely | Drizzle: 1 | Far wider dialect support, relational query builders, Studio, larger communities | Another schema DSL beside your API schemas |
| Durable workflows | Temporal, Inngest, Trigger.dev, Restate | Inngest SDK: 309 | Hosted dashboards, replay UIs, visibility at very large scale, multi-language | A separate server or SaaS, a separate SDK, separate deploy story |

Assembled: Hono + @hono/zod-openapi + Zod + BullMQ + Drizzle + Inngest = **331 packages, 137 MB**. Without the workflow engine: 24 packages. Semola: **1 package, 0.58 MB**, no transitive dependencies.

## Honest trade-offs

**Pick Semola when**

- You want one type system from route schema to client to job payload, and you value fewer moving parts over the best possible version of each part.
- A dependency audit is a real cost for you (regulated environments, supply-chain review, air-gapped builds). One package, readable in an afternoon per module.
- You already run Redis and Postgres or SQLite and do not want another service (Temporal server, Inngest cloud) for durable work.
- Bun is your runtime, or Node 22.18+ is.

**Pick the assembled stack when**

- You need a specific library's ecosystem: Prisma Studio, Bull Board, Temporal's UI and history search, Hono's middleware catalogue.
- You need dialects Semola does not have (MySQL, SQL Server, Mongo).
- Your workflows run at volumes or durations where a dedicated orchestrator with its own storage makes sense.
- You cannot accept pre-1.0 API churn.

**Pick a full framework (NestJS, AdonisJS, Encore) when**

- You want conventions, DI, generators and an opinionated project layout. Semola is a set of libraries, not a framework: it does not own your folder structure.

## Comparison pages plan

One comparison page ("Why Semola", `/why`) carries the table above and the trade-offs, with every number linked to its script. No per-competitor pages at launch: there are not enough real users to say anything about migration paths that is not speculation. Revisit `/vs/bullmq` and `/vs/temporal` once there are migration stories to cite.

## Things competitors do better (keep visible on /why)

- BullMQ: dashboard, flows, rate limiter, repeatable jobs ecosystem.
- Temporal: visibility, history search, versioning APIs, multi-language workers.
- Drizzle/Prisma: dialect coverage, query builders, introspection of existing databases.
- Hono/Fastify: plugin ecosystems, community size, benchmarks published by third parties.
