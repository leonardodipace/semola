# Strategy

## Audience

**Primary: the backend lead who has to sign off on the dependency tree.**
Maya runs a four-person platform team at a fintech. After the last npm supply-chain incident her security review asks for a justification of every transitive package. The current service has 640 of them. She is starting a new internal service (webhooks in, jobs out, a Postgres table, an OpenAPI spec for the partner team) and would like the review to take an afternoon instead of a sprint. She reads source before she adopts anything.

**Primary: the TypeScript developer tired of keeping five type systems in sync.**
Tomás has a Hono API, Zod schemas, a hand-maintained OpenAPI file that drifted two releases ago, BullMQ job payloads typed as `any` on the worker side, and Drizzle types that almost match the response schemas. He wants one place to declare a shape and have the route, the client, the spec and the tests agree.

**Secondary: the Bun adopter building something small but real.**
A solo developer or a two-person startup that already chose Bun. They want a queue and a cron job without standing up Temporal or paying for a workflow SaaS, and they want it to keep working when they move the API to Node or a Worker.

**Secondary: the evaluator who arrives from a search for one module.**
Searched "durable workflows typescript redis" or "typed openapi client without codegen". Needs to understand the one module fast, then discover the rest.

## Positioning

> Semola is the TypeScript backend toolkit that installs as one package with nothing in `dependencies`: routes, jobs, workflows and SQL that share one set of types.

**The single idea the site serves: one package you can read, instead of a dependency tree you have to trust.**

Every page earns its place by proving one part of that sentence: "one package" (footprint, per-module imports), "you can read" (small modules, MIT, real code on every page), "instead of a tree you have to trust" (measured comparison, types that flow without glue).

## Messaging hierarchy

**Headline**: A TypeScript backend toolkit with an empty `dependencies` field.

**Subhead**: Typed routes with OpenAPI, Redis queues, durable workflows and a SQL ORM in one package. Import the modules you use. The rest never loads.

**Pillar 1: Nothing to audit but us.** 1 package, 0 dependencies, 0.58 MB installed. The equivalent assembled stack measured at 331 packages (24 without a workflow engine). Proof: `footprint.json` and the script that produced it.

**Pillar 2: Declare a route once.** `defineRoute` gives you request validation, typed handlers, a typed client, an OpenAPI 3.1 document and an in-process test harness. The compiler refuses to send a field you did not declare. Proof: the real tsc error, the generated spec, the passing test.

**Pillar 3: Work that survives a crash.** Queues retry with backoff and reclaim jobs from dead workers. Workflows replay from history and resume in another process without repeating finished steps. Proof: a captured terminal transcript of a killed process.

### Objections and answers

| Objection | Answer on the site |
| --- | --- |
| "It is pre-1.0." | Yes. 0.6.x, with breaking changes possible in minor releases. Pin the exact version. 20 stable releases in twelve months with public notes. The changelog page is generated from them. |
| "Why not best-of-breed libraries?" | Often you should. `/why` lists what BullMQ, Temporal, Drizzle and Hono do better. Semola trades the best version of each piece for one type system and one package to review. |
| "Bun lock-in?" | Bun-first, not Bun-only. API, ORM, queue and workflow run on Node 22.18+ (checked in CI on this site). The API is a web-standard `fetch` handler. Redis modules take ioredis, node-redis or Valkey GLIDE through `semola/redis`. |
| "Who maintains this?" | Leonardo Dipace started it in December 2025. Two regular contributors. MIT licensed. Small enough to read and fork: we publish source size per module. |
| "Is it fast?" | We do not publish throughput numbers we have not reproduced. We publish what we measured: install size and bundle cost per module. |

## Voice

Calm, exact, confident, a little dry. Reads like an engineer who respects your time. Uses numbers with sources. Never sells harder than the code.

| Don't | Do |
| --- | --- |
| Supercharge your backend with a seamless, all-in-one toolkit. | One package. Nothing in `dependencies`. |
| Say goodbye to dependency hell! | `npm install semola` adds one folder to `node_modules`. |
| Blazing-fast, production-ready workflows that never fail. | Kill the process mid-step. Another one picks up the execution and skips the steps that already ran. |
| Not just an API framework, it's a complete platform. | `defineRoute` is the whole API surface you need on day one. |
| Ready to take your backend to the next level? | Install it and have a typed route running in about a minute. |

Rules: sentences under 20 words where possible. No exclamation marks. Numbers carry units and a source. Code identifiers in `monospace`. No em dashes. American spelling.

## Funnel

Land → understand in 10 seconds → see real code → install → first route working → docs → star on GitHub / follow releases.

| Page | Primary CTA | Secondary CTA |
| --- | --- | --- |
| Home | Get started (→ `/docs/getting-started`) | Copy `bun add semola` (also `c`) |
| Modules overview | Open a module page | Get started |
| Module page (api, queue, workflow, orm) | Read the full reference (→ `/docs/<module>`) | Get started |
| Why Semola | Get started | Read "Why one package" |
| Quickstart | Next: the API reference (→ `/docs/api`) | Star on GitHub |
| Docs pages | Next page in sequence | Edit on GitHub |
| Changelog | Watch releases on GitHub | Get started |
| Why one package (essay) | Get started | Why Semola |
| 404 | Home | Search (`⌘K`) |

## SEO

| Cluster | Intent | Example queries | Target page |
| --- | --- | --- | --- |
| Toolkit / framework | Evaluate | typescript backend framework, bun backend framework, typescript backend toolkit | `/` |
| Zero dependency | Evaluate, security | zero dependency typescript library, reduce npm dependencies, supply chain npm dependencies backend | `/`, `/why`, `/manifesto` |
| Typed API + OpenAPI | Build | openapi typescript, typed api client without codegen, generate openapi from zod | `/modules/api` |
| Redis queue | Build | redis queue typescript, bullmq alternative, bun job queue | `/modules/queue` |
| Durable workflows | Build | durable workflows typescript, temporal alternative typescript, saga compensation typescript | `/modules/workflow` |
| ORM | Build | typescript orm sqlite postgres, bun orm, node sqlite orm | `/modules/orm` |
| Getting started | Do | semola install, semola getting started | `/docs/getting-started` |
| Reference | Do | semola queue retries, semola workflow compensate, … | `/docs/*` |

Comparison pages: one honest `/why` at launch. No "X vs Y" pages until there are real migration stories to cite (see `research/alternatives.md`).

## Success metrics and events

| Metric | Definition | Event(s) |
| --- | --- | --- |
| Activation intent | Share of home visits that copy the install command or open the quickstart | `Install Copied`, `Quickstart Reached` |
| Depth | Share of quickstart visits that continue into the reference | `Docs Entered` |
| Community conversion | GitHub clicks per 100 visits | `GitHub Clicked` |
| Search usage | Searches per docs session; zero-result queries for content gaps | `Search Opened`, `Search No Results` |
| Broken paths | 404 hits by referrer | `404` |

Analytics: Plausible-compatible, cookie-free, no banner, loaded only on the production host. Targets for the first 90 days are set after two weeks of baseline traffic. No vanity targets before there is data.
