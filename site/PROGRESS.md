# Progress

Work log for the semo.la build. Dates are 2026.

## Phases

| Phase | Status | Output |
| --- | --- | --- |
| 1. Product research | Done (Dec 14) | `research/product.md`, `research/alternatives.md`; a real app built with semola 0.6.11 in `examples/`; 11 rough edges recorded |
| 2. Strategy | Done | `strategy/STRATEGY.md`: personas, positioning, messaging, voice, funnel, SEO clusters, events |
| 3. Information architecture | Done | Sitemap in `DECISIONS.md`; low-fidelity wireframes in `design/wireframes/` |
| 4. Design system | Done | `src/styles/tokens.css` (OKLCH, dark-first, tuned light), `/styleguide`; logo replaced by the project's own `logo.png` at the owner's request |
| 5. Copy | Done, revised per critique | On the pages; voice rules in `strategy/STRATEGY.md` |
| 6. Build | Done | Astro static site, Cloudflare config, CI workflow, OG images, llms.txt, RSS, search index |
| 7. Video | Skipped on purpose | Reasoning in `DECISIONS.md` → Video |
| 8. Audit loop | In progress | Iterations below |
| 9. QA video | Pending | `qa/semola-e2e-qa.mp4` |

## Audit loop

Each iteration runs `bun run qa` (html-validate, link check, axe WCAG 2.2 AA in both themes on every page, layout shift while scrolling, overflow at 375px, keyboard, reduced motion, JS budget, cspell, Lighthouse mobile), checks screenshots by eye, and, from iteration 3, collects three independent critiques.

Exit criteria: two consecutive iterations with every category at 9 or above, zero axe violations, zero broken links, zero console errors, zero layout shift, Lighthouse 100 on every audited page, every sample compiling, no blockers.

### Iteration 1 (automated only)

133 failures.

| Check | Result |
| --- | --- |
| html-validate | 53 errors: listbox flagged as "use <select>" on every page (false positive for an ARIA combobox), digit-leading ids in the ORM reference |
| Links | 1 broken: footer "MIT license" pointed at a LICENSE file the repo does not have |
| axe | `label-content-name-mismatch` on the search button, every page, both themes |
| Layout shift | 0.28 on `/modules/api` (mobile), 0.07 on `/docs/queue`, small shifts on `/` and 404 |
| Overflow at 375px | `/` and `/modules/api` |
| Keyboard | Escape did not close search (a search input clears itself on the first Escape) |
| JS budget | 3.2 KB gzipped on the home page |
| Spelling | 3 British spellings in otherwise US copy |
| Lighthouse | Performance 82–100, TBT up to 230 ms |

Fixes:
- Search button: removed the `aria-label` so its name is its visible text; the shortcut hint is `aria-hidden`; the label is visually hidden, not removed, on phones.
- Layout shift: per-platform metric-matched fallbacks for JetBrains Mono (Consolas, Menlo/DejaVu, Courier New scaled to the exact advance); hero glows sized in `rem` instead of a percentage of the hero, so a font swap cannot resize them.
- TBT: the reveal script measured every element with `getBoundingClientRect` in a loop, forcing a layout per element; it now hands them all to the IntersectionObserver. Long sections below the fold use `content-visibility: auto`.
- Overflow: grid tracks use `minmax(0, 1fr)` on phones; long inline code wraps below 640px.
- Escape closes the search dialog directly.
- License link points at the MIT text; the build now checks `package.json` says MIT. Adding a LICENSE file is in `LAUNCH.md`.
- html-validate: listbox and relaxed ids allowed, with the reason written next to the rule.
- Changelog filter also drops repository housekeeping (CI, Biome, CLAUDE.md, docs-site entries): 127 → 116 entries.
- Spelling standardized on US English.

### Iteration 2 (automated)

| Check | Result |
| --- | --- |
| html-validate | 0 errors, 30 pages |
| Links | 2,131 internal, 0 broken (external re-checked in iteration 3) |
| Browser, 60 page loads | 0 console errors, 0 axe violations, 0 layout shift |
| Overflow at 375px | 0 |
| Keyboard and reduced motion | 0 problems |
| JS budget | 3.2 KB gzipped |
| Spelling | 0 |
| Lighthouse mobile | 100/100/100/100 on `/`, `/modules/api`, `/modules/workflow`, `/why`, `/docs/getting-started`, `/docs/queue`; `/changelog` performance 99 on one run, 100 on re-run. LCP 754–911 ms, CLS 0 |

Between iterations 2 and 3, the owner asked to use the existing logo. The drawn mark was removed and every brand asset is now rendered from `logo.png` (see `DECISIONS.md` → Brand).

### Iteration 3 (automated plus three critiques)

Three reviewers ran independently against the iteration 2 build: a design lead (every page at 375/768/1280/1728, both themes, interaction states), a skeptical backend engineer (claims checked against the library source and probes against semola 0.6.11 and Redis), and a writing reviewer looking for AI tells. Full reports: `qa/critiques/{design,engineer,writing}-iter1.md`.

| Category | Score | Main reason |
| --- | --- | --- |
| Visual design | 7 | One section template everywhere; the crash table and inline code visibly broke |
| Typography | 7 | Display weight too heavy, mono words inside headlines, hyphens as dashes in docs ledes |
| Color & theming | 7 | Light surfaces nearly identical; gold data marks faded on white; two golds |
| Layout & responsiveness | 5 | Crash table overflowed at 1280; `/why` tables hid the Semola column on phones; stepped row rules |
| Interaction & motion | 6 | One generic fade; tabs switched with no transition; keyboard hints on phones |
| IA & navigation | 6 | No wayfinding on `/modules`; nav changed width entering the docs |
| Brand consistency | 6 | Four card styles, three table styles |
| Technical accuracy | 5 | "The compiler won't let a column leak" is false for a row already narrowed to the DTO type; replay model described wrongly; "Checked" wider than what ran |
| Honesty & proof | 7 | Footprint left out the Redis client and SQL driver Node needs; no load numbers |
| Code samples | 7 | Charge without an idempotency key, bearer token used as the user id, `redis` from nowhere, `signal!` |
| Quickstart & docs | 6 | Bun only, while the install widget offers npm |
| Trade-offs & objections | 6 | Missing: workflow concurrency 1 by default, crash loops, Redis Cluster, polling, upgrade coupling |
| Conversion | 6 | Would try `semola/api`; would not move queue or workflow work over on what the site said |
| Copy voice | 8 | Calm and exact; two factual slips on home, a repeated "X. Y." heading pattern |

Fixes:
- **Accuracy.**
  - The leak claim now says the check sees the value's static type, and that a narrowed row gets past it, on home, `/modules/api`, the manifesto and the quickstart.
  - The workflow page gains guarantees for "Concurrency is 1 by default" and "Crashes are not attempts". It also gains limits for one Redis primary, long histories and polling, and corrects the replay model (the handler replays before every step).
  - The queue page gains limits for crash redelivery, polling load, payloads being JSON, Cluster, and FIFO ordering.
  - The ORM page gains a limit for floating-point numbers.
  - The API page gains a "failures are 400s" limit.
  - Every claim above was checked against `src/lib` before it was written.
- **Proof.**
  - Postgres now runs in the sample suite, through `Bun.SQL` on Bun and `pg` on Node, with a CI Postgres service. pubsub on Node now runs over Redis.
  - The runtime table splits SQLite from Postgres and names the adapters that are not run.
  - The footprint measures a third stack, semola plus ioredis plus pg (22 packages, 2.7 MB), shown next to the other two.
  - `/why` mentions npm provenance, read from the registry at build time.
  - Home gains "Before you adopt" cards on upgrade coupling and on having no load numbers or public users.
- **Samples.**
  - The idempotency key is passed to the charge.
  - The token is verified, and the test checks that a forged token gets a 401.
  - The `redis` import is shown.
  - The optional `signal` is passed without `!`.
  - The SIGTERM comment matches what `stop()` does.
  - Each workflow sample sets `concurrency` explicitly.
- **Quickstart.** It gains an "On Node" section with `server.ts` and a `node:test` file. CI runs that file on Node 22.18.
- **Copy.**
  - Plain headings replace eight "X. Y." slogans.
  - The garbled runtime legend and the false "100% of commits" line are fixed.
  - "real", "measured" and the manifesto's closing lines are trimmed.
  - llms.txt now uses the module summaries and states the new caveats.
- **Design.**
  - **Breakages.** The crash demo uses container queries and full width. The `/why` types table stacks on phones, Semola first. The Minified column hides on phones. Table cells keep table layout, so row rules no longer step. Inline code wraps instead of overflowing cards.
  - **Links and layout.** Prose links use one style. Code blocks get proper spacing in the docs. Section heads are split at 1024 px and up. Footprint and durability sit on sunken bands. Section padding is tighter.
  - **Light theme.** Surfaces are more separated. A stronger gold is used for data marks. Terminals get their own surface. The two golds are now one family. Gold is no longer used for breadcrumbs, the changelog's "Changed" label, or links.
  - **Navigation.** `/modules` has a sticky module index with scroll-spy. The nav keeps one width on every page. The docs menu shows the current page.
  - **Components.**
    - The changelog has fixed columns, with PR numbers inline on phones.
    - Contributor cards show each person's commit share.
    - Search hides its key hints when there are no results, and keyboard hints are hidden on touch screens.
    - The hero tab underline slides, and panels crossfade.
    - Display weight is 580.
    - Screenshots force `content-visibility` sections to paint.

### Iteration 4 (owner review, three critiques, restyle)

The owner's review of the iteration 3 build said it "doesn't look like it was made by the Linear team at all". That was right. The hero was centred and 100 px, and gold coloured the headline word, buttons, tabs and glows. The sections alternated sunken bands, and the nav and the content had different widths. The design system was reworked before the design critique ran, so that critique judged the new look against Linear's bar. The engineer and writing critiques judged the iteration 3 content. Reports: `qa/critiques/{design,engineer,writing}-iter2.md`.

| Category | Score | Main reason |
| --- | --- | --- |
| Visual design | 6 | Every home section used the same template; the hero frame had a double bezel and an empty right half |
| Typography | 6.5 | Display type right (Inter 520, 64 px); copy broken up by bordered inline-code chips |
| Color & theming | 7.5 | Disciplined monochrome with gold for data only, but flat: no light or depth |
| Layout & responsiveness | 6 | Docs grid off the nav grid by 32 px; runtime table and code clipped at 375 |
| Interaction & motion | 5 | No hero entrance, a per-tab underline, a generic search dialog |
| IA & navigation | 7 | Clear; "Get started" three times in the first screen; weak `/modules` jump bar |
| Brand consistency | 6 | Logo and 404 are the only brand moments; three card styles on module pages |
| Technical accuracy | 7 | Workflow polling card off by a factor of `concurrency`; typed-client and OpenAPI claims unconditional |
| Honesty & proof | 8 | "MIT licensed" with no LICENSE file; Node "Checked" is a smoke check |
| Code samples | 7 | `:memory:` beside the migration CLI, a compensation that skipped failed steps, a cron handler that could crash the process |
| Quickstart & docs | 7 | Built-in schema cannot parse a numeric query parameter, unstated |
| Trade-offs & objections | 7 | Missing: hung steps block the workflow, the client cannot go in a browser bundle, CommonJS types |
| Conversion | 6 | Would try `semola/api` and the queue; not the workflow without step timeouts and load numbers |
| Copy voice | 8 | Dry and exact; "this site" as narrator, one caveat pasted across pages |

Exit criteria: not met.

Fixes:
- **Design system (owner).**
  - The interface is monochrome cool grey. Gold (`--brand`) marks measured data only.
  - Primary buttons are neutral pills. The hero is left-aligned at 64 px, weight 520, with no coloured word.
  - The nav has links on the right and a secondary "Get started" pill. The nav and the page share one 76 rem container.
  - The OG cards use the same palette. Recorded in DECISIONS.md.
- **Design critique.**
  - **Hero.** The hero frame is one surface, lit from above and fading into the page. The client pane gains the compiler's real hover type for `user`, from `artifacts.userType`, which was captured but unused.
  - **Hero detail.**
    - One tab indicator slides between tabs. It is measured on first click, not at load.
    - Headline, lead, actions and frame enter in sequence.
    - The release chip sits above the headline, and the copy button lost its key hint.
  - **Home rhythm.**
    - The two-digit section index.
    - Major and quiet section spacing.
    - Durability on a full-bleed band.
    - "One route definition" as a numbered, ruled list.
    - "Before you adopt" as ruled text instead of cards.
  - **Type.**
    - Inline code is a borderless tint in the surrounding colour, with no tint in leads and footnotes.
    - One lead style at every width.
    - Tighter display tracking at 1024 px and up.
  - **Module pages.** Limits are a ruled two-column list instead of eleven cards. The OpenAPI block is capped at 32 rem and scrolls. H1s get 22ch.
  - **Mobile.**
    - The runtime table becomes one card per module, every runtime labelled.
    - Code blocks fade at the right edge.
    - The menu ends in a full-width "Get started" pill.
  - **Docs.** The grid uses the site container, so the sidebar text lines up with the logo.
  - **Search.** Single-line rows with kind icons, grouped suggestions, bold matches and a marked selected row. The panel is translucent.
  - **Smaller items.**
    - `/why` section heads use the split layout.
    - Per-package bars are gold like the other measurements.
    - The changelog filter is a pill.
    - The quickstart callout is neutral.
    - The focus ring no longer changes an element's radius.
    - The 404 button has no key hint.
- **Engineer critique.**
  - **API.**
    - The client imports the server module: limit card, home bullet and `/why` row.
    - `date()` fields arrive as strings.
    - One unconvertible schema breaks the OpenAPI document; OpenAPI needs Zod 4, ArkType or the built-in schema.
    - Query values are strings.
    - Node `serve()` buffers bodies and needs 22.3.
  - **Workflow.**
    - "Steps have no timeout" guarantee.
    - The polling card now says `defineWorkflow()` starts `concurrency` pollers in every importing process.
    - Reordering fails with a nondeterminism error and skips compensations.
    - Woken sleepers queue for a slot.
    - Retention wording; failover can re-run steps.
  - **Samples.**
    - The checkout compensation releases by order id.
    - Trial sign-up uses an idempotent `executionId`.
    - The cron handler catches its errors and says it runs on every replica.
    - The ORM sample uses a file database, and the page shows `semola.config.ts`.
  - **Honesty.**
    - "MIT licensed" became "`package.json` declares MIT; there is no LICENSE file yet". The footer links to `package.json`.
    - The Node "Checked" footnote says it is a smoke check.
    - The manifesto gives the Node package count.
    - "856 human commits".
  - **Other.**
    - The queue gains "No job handles" and failover loss.
    - The `.default()` card points to `.dbDefault()`.
    - The changelog intro names the 0.6.11 `createOrm` change and `--exact`.
    - Getting started covers ESM-only types, query coercion and `--exact`.
    - "Standalone" Valkey GLIDE.
    - CI sets up Node before the transcripts check.
    - llms.txt carries the new caveats.
  - **Library.** The changes the library itself needs are listed in LAUNCH.md.
- **Performance.**
  - Reveal-on-scroll never hides what is on screen at load. Before, it held back the LCP paragraph on module pages until the script ran.
  - `/why`, Limits and "Works with" sections skip layout until they come near the viewport.

Automated, after the fixes:
- 30 pages, html 0 errors.
- Links: 2,210 internal and 180 external, 0 broken.
- 60 page loads: 0 console errors, 0 axe violations, 0 overflow at 375.
- Interaction: 0 problems. Home JS: 3.8 KB gzipped. Spelling: 0 unknown words.
- Lighthouse: 100 on all four categories for 7 pages.
  - In the full run, `/modules/workflow` scored 0.99 (TBT 97 ms). Three isolated runs scored 100 (TBT 0 to 60 ms).
  - Blocking time on this machine swings by about 100 ms from run to run.

### Iteration 5 (three critiques of the restyle, then fixes)

The design critique judged the iteration 4 restyle. The writing and engineer critiques judged the iteration 4 content. Reports: `qa/critiques/{design,engineer,writing}-iter3.md`.

| Category | Score | Main reason |
| --- | --- | --- |
| Visual design | 7 | Hero now considered; the frame was clipped, and long pages repeat one row template |
| Typography | 7.5 | Display and leads right; 12 px footnotes, and a selector bug kept code chips in leads |
| Color & theming | 7.5 | Both themes finished; glow with a hard edge, an invisible band, dark shadow in light |
| Layout & responsiveness | 7 | Docs aligned and tables turn into cards; tall hero at 375, empty module hero halves |
| Interaction & motion | 7 | Hover, sliding tabs, entrance, grouped search; no signature moment |
| IA & navigation | 7.5 | One primary per viewport, sticky jump bar; search groups lost on query |
| Brand consistency | 6 | Eyebrows numbered only on home; the changelog adds green and blue |
| Reads as Linear-quality | 6.5 | Components pass; composition and finish remain |
| Copy voice & clarity | 8 | API caveats said twice each; the pre-1.0 warning on five pages |
| Human-sounding | 8 | Ten cards restate their title; queue and workflow share four cards |
| Headline & CTA quality | 8 | Three links or headings that did not match their target |
| Technical accuracy | 8 | Compensation and queue reclaim sentences were wrong |
| Honesty & proof of claims | 8 | llms.txt pointed at an old stub; three silent failure modes were undisclosed |
| Code samples | 8 | `startSync` without a timeout or id; no refund compensation |
| Quickstart & docs experience | 8 | Nothing on Bun's development error page or JSON-only bodies |
| Trade-offs & objection handling | 7 | Backlog spin, silent workers, no upsert, DDL gaps not stated |
| Conversion | 7 | Needs library work: step timeouts, back-off, an error hook, a LICENSE file |

Fixes:

- **Design.**
  - Lit hero frame without clipping, one glow, light-mode shadow.
  - `/modules` rows open in place; the jump bar uses 13 px sans and aligns with the container.
  - Module heroes put the facts in a card in the right column.
  - The band registers in dark, and code blocks fade at their scroll edges.
  - Search keeps its groups while filtering.
  - `/why` eyebrows are numbered like home's.
  - Changelog kinds are neutral with a dot.
  - Manifesto numerals are quiet and tabular.
  - The footer's duplicate release line is gone.
  - Reference code blocks in the docs get the same 40 px header bar as the site's samples, with the language and a visible copy button. It is drawn in CSS from Shiki's `data-language`, so nothing shifts.
  - **Signature moment:** the crash ledger plays in column by column when it scrolls into view, so the reader watches process A die and process B pick the run up. It is off under reduced motion.
- **Copy.**
  - Each API caveat is said once, in its card.
  - The full pre-1.0 warning stays only on the changelog, the 0.x card and llms.txt.
  - The quickstart's install command now pins the version (`--exact`).
  - Workflow cards that mirrored the queue's now say what is specific to workflows.
  - Ten cards start at the new information.
  - The "Two people" card and the maintainers paragraph were rewritten.
  - CTAs match their targets.
  - The manifesto is named "Manifesto" everywhere.
- **Engineering honesty.** New limit cards:
  - Uncaught errors on Bun show a stack trace.
  - Validation is synchronous.
  - JSON bodies only.
  - Error responses are untyped on the client.
  - A backlog behind a full slot count spins.
  - Worker errors are silent (queue and workflow).
  - No upsert.
  - Migrations cover common DDL only.
  - Also corrected: the compensation sentence (undos stop at the first that runs out of retries), queue reclaim timing (twice the job timeout, at least 60 s), and the long-sleep upgrade path. The quickstart now covers `NODE_ENV=production` and `onError`.
- **Samples.**
  - The checkout calls `startSync` with an `executionId` and `timeoutMs`, and refunds in a compensation.
  - The runtime sample shows a catch-all `onError`; its test checks that a thrown error comes back as a plain 500.
  - The i18n sample warns that `setLocale` is shared.
  - The pub/sub sample shows where its two connections come from and says delivery is at most once.
  - The errors sample uses `node:fs` and `mightThrowSync`.
- **llms.txt.** Links the quickstart page itself; the stale `getting-started.md` twin is no longer built. It also carries the new caveats.
- **Performance.**
  - JetBrains Mono is preloaded and `optional`, which removed an intermittent layout shift on docs pages.
  - Lighthouse in `bun run qa` is now the median of three runs (see DECISIONS.md).

Automated, after the fixes:
- 30 pages, html 0 errors.
- Links: 2,242 internal and 180 external, 0 broken.
- 60 page loads: 0 console errors, 0 axe violations, 0 overflow at 375.
- Interaction: 0 problems. Home JS: 3.8 KB gzipped. Spelling: 0 unknown words.
- `bun test examples`: 26 pass, twice in a row. `bun run check`: clean.
- Lighthouse, median of three: 100 in all four categories on all 7 pages. LCP 756 to 948 ms, CLS 0.

### Iteration 6 (three critiques, then fixes)

Reports: `qa/critiques/{design,engineer,writing}-iter4.md`. The design critique found four bugs that component screenshots had hidden. Each was a style that compiled to something the browser never applied. `bun run qa` now checks for each one.

| Category | Score (iter 5) | Main reason |
| --- | --- | --- |
| Visual design | 7.5 (7) | `/modules` is an index now; module heroes put the spec card above the H1 (a scoping bug) |
| Typography | 8 (7.5) | Code reset and captions fixed; card titles used three sizes |
| Color & theming | 8.5 (7.5) | Band, light shadow and changelog fixed; the search panel was see-through |
| Layout & responsiveness | 7.5 (7) | Hero frame contents spilled past its border; duplicate copy buttons on the quickstart |
| Interaction & motion | 7 (7) | Ledger play-in is a real moment; the hero entrance never ran, and the code fades were dead in production CSS |
| IA & navigation | 8.5 (7.5) | Grouped search, index page; eyebrows were not links, and the jump bar was redundant |
| Brand consistency | 7 (6) | One eyebrow system; no recurring motif |
| Reads as Linear-quality | 7.5 (6.5) | Composition passes; the module first screens did not |
| Copy voice & clarity | 8.5 (8) | The workflow "in flight" caveat was said four times |
| Human-sounding | 8.5 (8) | New cards were written in queue/workflow pairs |
| Headline & CTA quality | 9 (8) | Plain, specific headings, and CTAs that match their targets |
| Technical accuracy | 8 (8) | The ORM DDL workaround is undone by SQLite rebuilds; the rename advice ignores Semola upgrades |
| Honesty & proof of claims | 8.5 (8) | `bun run check` was red (see below) |
| Code samples | 9 (8) | Checkout, runtime and i18n samples are right |
| Quickstart & docs experience | 8.5 (8) | Valibot paired with an OpenAPI route; the client transcript came from an inline copy |
| Trade-offs & objection handling | 8 (7) | Two pieces of new advice were wrong |
| Conversion | 7.5 (7) | Waits on library work (LAUNCH.md) |

Correction to iteration 5: it said `bun run check` was clean. That check ran before the Lighthouse-median change to `scripts/qa.ts`, which then failed the type check. CI would have been red. It is fixed, and every claim below comes from a run made after the last edit.

Fixes:

- **Build and scoping bugs.**
  - Module heroes: a scoped `> *` selector beat `.meta`, so the spec card sat above the H1. Now `> :not(.meta)`.
  - The hero entrance: `.js .enter` compiled to `.js[data-astro-cid]`, which never matched `<html>`. Now `:global(.js)`.
  - The code-edge fades: the minifier folded the longhands into an `animation` shorthand Chromium drops. The timeline now sits in its own rule.
  - The hero frame: `overflow: hidden` had been left loose inside a media query and dropped.
  - `bun run qa` now checks that the entrance and the code fades compute a real animation, and that the module spec card sits to the right of the H1.
- **Design.**
  - The hover card sits inside the client pane, under a dotted `user`, at the code's font size.
  - Wide features align their heading to the top.
  - The quickstart has one copy button per block.
  - The phone ledger plays process by process. Cells after the crash wait a beat, and "Died here" scales in.
  - `/modules` rows animate their height; the redundant jump bar and the "Import" pair are gone.
  - The search panel is opaque.
  - Card titles are one size (`--text-card-title`, 14 px mono).
  - Home eyebrows link to the page that goes deeper.
  - The `/why` KB column is aligned.
  - **Brand motif:** semolina grains from the 404 sieve. One grain is the bullet on unnumbered eyebrows and in the empty search state; three sit under the footer tagline (DECISIONS.md).
- **Copy.**
  - The workflow upgrade advice now separates code changes (rename, and keep the old definition deployed) from Semola upgrades (keep a worker on the old version). The home 0.x card says the same.
  - The ORM DDL card says SQLite rebuilds drop hand-added SQL.
  - `stop()` on SIGTERM for workflows.
  - Valibot and OpenAPI in the quickstart.
  - Queue idle load is 60 commands a second, not 30.
  - Key names use `<name>`, not Cluster-style braces.
  - Queue and workflow twin cards were rewritten; the API cards were reordered by task.
  - The install widget is pinned everywhere.
  - Nits from the writing report.
- **Samples and CI.**
  - The quickstart transcript runs `examples/quickstart/client.ts` itself, through a port shim.
  - The middleware declares its 401.
  - The checkout handles `status: "timeout"`.
- **Performance.**
  - Reference docs render their copy buttons at build time (a Shiki transformer). Before, a script rewrote every `<pre>` on load and read `innerText`, which forced layout. `/docs/api` TBT dropped from about 410 ms to about 30 ms, and the page joins the Lighthouse set.
  - QA waits for reveal transitions to finish before axe runs, with a cap.
  - The Lighthouse median is now over five runs.

Automated, after the fixes. Each line comes from a run made after the last edit:
- 30 pages, html 0 errors.
- Links: 2,231 internal and 180 external, 0 broken.
- 60 page loads: 0 console errors, 0 axe violations, 0 overflow at 375.
- Interaction: 0 problems, including the new silent-style checks. Home JS: 3.9 KB gzipped. Spelling: 0 unknown words.
- `bun test examples`: 26 pass. `bun run check`: exit 0. `bun run transcripts:check`: match.
- Lighthouse, median of five: 100 in all four categories on all 8 pages, `/docs/api` included. LCP 756 to 848 ms, CLS 0, TBT 1 to 67 ms.

### Iteration 7 (three critiques, then fixes)

Reports: `qa/critiques/{design,engineer,writing}-iter5.md`. Writing reached 9 in every category. The design critique found three more styles that compile but do something other than what was written; `bun run qa` now asserts each one's computed state.

| Category | Score (iter 6) | Main reason |
| --- | --- | --- |
| Visual design | 8.5 (7.5) | Heroes and frames right; the hover card sat in the hero's fade, and one grid column ended early |
| Typography | 8.5 (8) | Card titles unified; module H2s at 25 px under a 64 px H1, `/why` number columns unaligned |
| Color & theming | 9 (8.5) | Opaque search panel; no theme-specific problems left |
| Layout & responsiveness | 8.5 (7.5) | No spill; the search empty state broke into columns at 375, the phone runtime table was 1,500 px of cards |
| Interaction & motion | 8 (7) | Entrance, tabs, rows and home ledger work; the workflow-page ledger played its ending first |
| IA & navigation | 8.5 (8.5) | Eyebrows link; search showed "12 results" above "No matches" |
| Brand consistency | 7.5 (7) | The single grain read as a status dot, the same gold as data |
| Reads as Linear-quality | 8 (7.5) | First screens pass; the three bugs above were visible within a minute |
| Copy voice & clarity | 9 (8.5) | Sentence-level fixes only |
| Human-sounding | 9 (8.5) | Twin cards gone |
| Headline & CTA quality | 9 (9) | Two label mismatches |
| Technical accuracy | 8.5 (8) | The upgrade advice left out the rename it depends on: old and new deploys sharing a name both claim its runs |
| Honesty & proof of claims | 9 (8.5) | `bun run check` green; transcripts from the real files |
| Code samples | 9 (9) | Holding |
| Quickstart & docs experience | 8.5 (8.5) | The Node `server.ts` was type-checked but never run; the library reference repeats corrected claims |
| Trade-offs & objection handling | 8.5 (8) | Queue `stop()` does not abort handlers; the poll interval does not cap throughput |
| Conversion | 8 (7.5) | Waits on library work (LAUNCH.md) |

Fixes:

- **Design bugs, each with a `bun run qa` guard.**
  - Search: the empty state's `display: flex` beat the `hidden` attribute. A global `[hidden] { display: none !important }` now guards every component, and QA asserts "No matches" is hidden while results show.
  - Ledger: arming the reveal faded pills out with the play-in's stagger, so late cells were still lit on arrival. Transitions now run only on the way in, for the ledger and for every `[data-reveal]`. QA asserts every pill is at opacity 0 just after arming on `/modules/workflow`.
  - Hover card: it opens above its token, as an editor's hover does, inside the opaque half of the hero's fade. Its inline `--line` had shadowed the colour token; the positional variables are now `--at-line` and `--at-col`. QA asserts the card is above the token and in the top half of the frame.
- **Design.**
  - The home module grid is open columns under a top rule, and `schema` moved to "Data and auth" (6/5/6).
  - Code fades cover terminals and reference docs, code and terminals fade on the left once scrolled, and the line-number gutter is sticky.
  - The capped OpenAPI block has an Expand pill.
  - Module-page H2s are 32 px at desktop widths.
  - `/why`: MB and KB columns right-aligned in fixed tracks; the Types table sets prose in sans and identifiers in mono.
  - The phone runtime matrix is a compact glyph table (words kept for screen readers).
  - No pulsing underline without its card below 960 px; no highlighted-line marker peeking through the phone excerpt; no "left/right" directions in copy that stacks.
  - Brand: the single gold dot is gone. The mark is three shaded grains at 33 × 18 in the footer and empty search, and the 404 sieve's grains are now the same gold. Rule recorded in DECISIONS.md: gold is data or the three-grain mark.
- **Copy and accuracy.**
  - Upgrade advice on home, `/modules/workflow` and llms.txt: rename in the upgraded deploy, keep the old name only in a worker pinned to the old version.
  - ORM DDL card lists every change that rebuilds a SQLite table or re-adds a Postgres foreign key.
  - Queue `stop()`: waits up to `timeout` without aborting; set the shutdown grace period above it. Same in the sample comment.
  - Home load card: the poll interval is pickup latency, not a throughput cap.
  - Workflow `stop()` aborts step signals; idle load counts scripts and commands; alert commands (`LINDEX`, `ZRANGEBYSCORE`) are given.
  - Writing fixes m1–m6 and the nits.
  - `/docs/api`, `/docs/queue`, `/docs/workflow` and `/docs/orm` point to the module page's limits until the library's `docs/*.md` are corrected (LAUNCH.md lists each correction, including the `{name}` braces).
- **CI.** The Node quickstart `server.ts` now runs on Node and is called over HTTP, so "every file on this page is compiled and run in CI" holds.

Automated, after the fixes. Each line comes from a run made after the last edit:
- 30 pages, html 0 errors.
- Links: 2,235 internal and 180 external, 0 broken.
- 60 page loads: 0 console errors, 0 axe violations, 0 overflow at 375.
- Interaction: 0 problems, including the three new guards (search empty state, ledger arming, hover card position). Home JS: 3.9 KB gzipped.
- Spelling: the first run flagged `LINDEX`, `ZRANGEBYSCORE` and `WITHSCORES`; they are in `cspell.json` now, and a rerun is clean.
- `bun test examples`: 26 pass. `bun run check`: exit 0. `bun run transcripts:check`: match. The Node quickstart server answers `GET /hello/node` on Node.
- Lighthouse, median of five: 100 in all four categories on all 8 pages. LCP 755 to 835 ms, CLS 0, TBT 0 to 40 ms.

### Iteration 8 (three critiques, then fixes)

Reports: `qa/critiques/{design,engineer,writing}-iter6.md`. No blockers or majors from writing or engineering. Engineering reached 9 in every category except Conversion, and writing held at 9. Design found one more style that compiled but never applied, this time the nav's blur. The build now fails on that whole class of bug.

| Category | Score (iter 7) | Main reason |
| --- | --- | --- |
| Visual design | 8.5 (8.5) | The hover card and grid are fixed; the nav had no blur, so text showed through it on every page |
| Typography | 9 (8.5) | Module H2s, `/why` columns and the Types table fixed |
| Color & theming | 9 (9) | Holding |
| Layout & responsiveness | 9 (8.5) | Search empty state, phone runtime table and gutter fixed |
| Interaction & motion | 8.5 (8) | The ledger and the hover card are fixed; Collapse lost the reader's place |
| IA & navigation | 8.5 (8.5) | Search buried module pages under their own sections; no on-page TOC below 1181 px |
| Brand consistency | 8 (7.5) | One legible three-grain mark; the 404 sieve's geometry was loose |
| Reads as Linear-quality | 8.5 (8) | The nav blur was visible within seconds on every page |
| Copy voice & clarity | 9 (9) | The rewritten cards got long: three are now the longest on the site |
| Human-sounding | 9 (9) | ", so" chains on the workflow page |
| Headline & CTA quality | 9 (9) | Holding |
| Technical accuracy | 9 (8.5) | `CREATE INDEX CONCURRENTLY` cannot go in a migration, because each migration runs in one transaction |
| Honesty & proof of claims | 9.5 (9) | Every re-measured figure matched |
| Code samples | 9 (9) | Holding |
| Quickstart & docs experience | 9 (8.5) | The docs notice missed the raw `.md` copies and the index |
| Trade-offs & objection handling | 9 (8.5) | The upgrade advice was verified by a probe |
| Conversion | 8.5 (8) | Mainly library work: a LICENSE file, step timeouts, backoff (LAUNCH.md) |

Fixes:

- **The nav blur, and the class of bug behind it.**
  - `Nav.astro` declared `backdrop-filter`, then `-webkit-backdrop-filter`. The minifier kept only the prefixed form, which Chromium ignores. The nav now has the unprefixed property only, a denser fill, and a solid fallback where the filter is unsupported.
  - `scripts/check-css.ts` runs in postbuild. It fails the build when any built rule has a `-webkit-` declaration without its standard twin. On the previous build it found the nav bug on all 30 pages.
  - `bun run qa` asserts that the nav's computed `backdrop-filter` is not `none`.
- **Search.** Matches start at a word, so "orm" no longer finds "formatters". Module titles score without `semola/`, pages and modules outrank sections, and a page contributes at most three sections. QA asserts that "workflow", "queue", "orm" and "api" each list their module or reference page first.
- **Code blocks.**
  - Collapse keeps its button under the pointer while the block shrinks.
  - The Expand pill sits in its own band, and the fade switches off once a block is expanded.
  - Reference code drops the "ts" header bar, floats its copy button top-right, and fades on the left like the rest.
- **Docs.** Below 1181 px, reference pages show an "On this page" list under the lead.
- **Home.** On phones and tablets the hero excerpt starts at line 9, so it shows the route that the caption names.
- **Scroll height.**
  - Dropping `content-visibility` everywhere was tried first. It raised home TBT to 130 to 230 ms (Lighthouse 96), so it stays where the page has highlighted code.
  - Each kind of deferred section (home and `/why` sections, features, limits, related) now gets its measured mean content height at three widths. The first-load height error fell from up to 3,251 px (home at 375) to between 3 and 713 px on those pages.
  - The changelog renders in full: it has no highlighted code, so deferring saved little. It was also the source of an 11,841 px height error and a Lighthouse target-size failure. Its estimated boxes were shorter than their content, so their links overlapped the next release.
  - Its module chips and links are now at least 24 px tall.
- **Nits.**
  - The 404 sieve's mesh now sits behind the rim, with the grains resting on it.
  - The `/why` number headers sit over their numbers.
  - The manifesto numbers use the mono `01` form.
  - The footer has three columns at 375.
  - The docs index tables span the column.
  - The mobile menu's GitHub row has an external-link glyph.
- **Copy and accuracy.**
  - The ORM card is split in two:
    - "Migrations cover common DDL only" now says each migration runs in one transaction, so `CREATE INDEX CONCURRENTLY` runs outside the runner.
    - "Later migrations can undo hand-written SQL" names exactly what rebuilds a SQLite table.
  - The home 0.x card is shorter and links to "Upgrading with runs in flight".
  - The workflow cards:
    - "No versioning API" leads with the mechanism and adds `getWorkflow()` and `cancelWorkflow()` for reading old runs.
    - "Recovery waits for the lease" says that a step ignoring its signal keeps `stop()` waiting, forever if it never settles. A source check confirmed this.
    - The sleep section points to "Runs waiting for a slot spin".
  - Queue `stop()` is one clear paragraph, and it contrasts with `workflow.stop()`.
  - llms.txt:
    - The upgrade bullet is split in three.
    - The SQLite line matches the ORM cards.
    - A queue `stop()` line is added.
  - The writing nits are fixed. The Bun version on `/modules/api` now comes from build data.
  - The /docs notice now:
    - names the module page;
    - appears on the index, with its two corrections;
    - is prepended to the raw `.md` copies that llms.txt sends agents to.
  - LAUNCH.md adds the two missing queue "drain" lines, a migration opt-out of its transaction, and corrected launch-post drafts.
- **Environment.** The long-running preview server hit its two-hour limit and stopped. Checks now start a server for their own run and stop it afterwards (`qa/wip/with-server.sh`).

Automated, after the fixes. Three full QA runs were made, and two of them overlapped another session's test suites on this machine (8 parallel runners plus `bun test` workers). That load raised LCP from about 755 to about 800 ms and TBT on every page, including unchanged ones.
- **Run 1, quiet machine** (LCP 754 to 759 ms on every page). All iteration-8 changes except the changelog fix below.
  - html 0 errors.
  - Links: 2,513 internal and 180 external, 0 broken.
  - 60 page loads with 0 problems and 0 overflow at 375.
  - Interaction: 0 problems, including the new nav-blur and search-ranking guards. Home JS 4.1 KB gzipped.
  - Lighthouse, median of five: performance 100 on all 8 pages, TBT 6 to 28 ms.
  - It failed on two things. `psql` was not in the dictionary (added). `/changelog` accessibility was 96 (target size), which led to the changelog fix in the list above.
- **Runs 2 and 3, under the other session's load.**
  - Everything except Lighthouse performance passed: html, links, page loads, interaction and spelling (0 unknown words).
  - Accessibility, best practices and SEO were 100 on all 8 pages, `/changelog` included.
  - Performance:
    - In run 3, the five pages measured before the load restarted scored 100 with TBT 0 to 7 ms.
    - The pages measured after it scored 97 to 99.
    - A targeted re-run of those three pages, five runs each, still under load, gave medians of 100 (`/docs/queue`, `/changelog`) and 99 (`/docs/api`, TBT 80 to 148 ms).
  - Since run 1, nothing that `/docs/api` loads has changed.
- **Changelog on a quiet machine,** after its fix: performance 100 in three runs, TBT 0 to 10 ms; accessibility 100.
- `bun test examples`: 26 pass. `bun run check`: exit 0. `bun run transcripts:check`: match. Postbuild `check-css`: clean.
- **Still owed:** one full QA run on a quiet machine. The next iteration's QA will provide it.

### Iteration 9 (three critiques, then fixes)

Reports: `qa/critiques/{design,engineer,writing}-iter7.md`. No blockers, and no majors from writing or engineering. Every iteration-8 finding was verified as fixed, except half of a `/why` table nit and the `/docs.md` notice. Design found the fifth style in a row that compiled but changed nothing: `.btn-secondary:hover` set the resting colour again.

| Category | Score (iter 8) | Main reason |
| --- | --- | --- |
| Visual design | 9 (8.5) | Nav blur, Expand band and reference code fixed; copy button over code at 375 |
| Typography | 9 (9) | Workflow Guarantees at 13 px next to Limits at 15 px |
| Color & theming | 9 (9) | Holding |
| Layout & responsiveness | 9 (9) | Holding |
| Interaction & motion | 8.5 (8.5) | The nav's "Get started" had no hover; reference copy gave no feedback in place |
| IA & navigation | 9 (8.5) | Search and the mobile TOC fixed; anchors landed 112 px below the nav |
| Brand consistency | 8 (8) | The mark is right but appears in only three places |
| Reads as Linear-quality | 9 (8.5) | Nothing broken at rest |
| Copy voice & clarity | 9 (9) | "No versioning API" grew to 130 words; the /docs notice read as agreement |
| Human-sounding | 9 (9) | ", so" count on the workflow page down from 12 to 10 |
| Headline & CTA quality | 9 (9) | The home link "Upgrading with runs in flight" matched no card |
| Technical accuracy | 9 (9) | The SQLite in-place rule was wrong for unique columns and renames (probe) |
| Honesty & proof of claims | 9.5 (9.5) | Footprint and bundle sizes reproduced exactly |
| Code samples | 9 (9) | Holding |
| Quickstart & docs experience | 9 (9) | `/docs.md` had no notice; the `.md` notice broke front matter |
| Trade-offs & objection handling | 9 (9) | Holding; minor 1 was the one unsafe sentence |
| Conversion | 8.5 (8.5) | Library work only (LAUNCH.md) |

The exit condition still fails on Interaction (8.5), Brand (8) and Conversion (8.5). The reviewers scoped the first two to the fixes below. Conversion needs library changes (a LICENSE file, a step timeout), which this project does not make.

Fixes:

- **Buttons.**
  - `.btn-secondary:hover` now moves to `--surface-3` with the stronger border.
  - `bun run qa` hovers one button of each variant and fails if the background, border and text colour all stay the same.
- **Anchors.** The root `scroll-padding-top` already covers every target. The five element-level `scroll-margin-top` rules that added to it were removed (prose headings, `/modules` rows and featured items, `/why` sections, changelog releases). `/docs/queue#shutdown`, `/modules#cache` and `/modules/workflow#upgrading` now land 24 px below the nav, and QA asserts the first.
- **Reference copy.**
  - The Shiki transformer now emits idle and done icons, so the button swaps to a check like every other copy button.
  - On phones the button has a code-coloured shoulder, so a long first line fades under it instead of being cut.
  - The first build still shipped the old buttons: Astro caches rendered Markdown and does not notice changes to files the config imports. `bun run build` now clears that cache first (`scripts/clear-content-cache.ts`), and QA fails if a reference copy button has no copied state.
- **Brand.** The copy confirmation toast shows the three-grain mark in place of the green check, and the grains drop into place within 300 ms (static with reduced motion). The toast appears on every copy, site-wide. DECISIONS.md lists the new use.
- **Workflow page.**
  - Guarantees use the Limits list's sizes (15 px body, 17 px titles, 48 px gutter).
  - The ledger caption sits 32 px above the next block.
  - "No versioning API" is split into "No versioning API" (changing steps) and "Upgrading with runs in flight" (`#upgrading`). Old runs are read and cancelled from the old version, since a new version may not parse what an old one stored. The home link goes to that card, and the second home link, now "Polling and slot limits", goes to `#polling`.
  - `stop()` waits for a running compensation without aborting it, which "Steps have no timeout" now says.
  - Three ", so" sentences split, one imperative moved out of a "so" clause, and "far" removed.
- **ORM.** The SQLite rule now matches `sqlite.ts:40-80`: only nullable or constant-default column adds, column drops, renames and index changes stay in place, never for a unique or primary-key column. The sentence leads with what stays in place. The DDL card ends on the remedy.
- **Queue.** `stop()` also waits for the `onSuccess`, `onRetry` and `onError` hooks, so the grace period must cover them. The JSON card says what compile-time checking misses and gives the remedy.
- **Docs and Markdown copies.**
  - The /docs correction is now two plain sentences.
  - The `.md` notices sit below the front matter, say which source wins, and `/docs.md` carries the /docs corrections (`src/lib/md-notice.ts`).
  - The mobile TOC reads "On this page (25 sections)", and both TOCs are labelled "On this page".
- **llms.txt.** The ORM bullet is split into three. The rename bullet states the procedure. The `stop()` bullets carry the signal and compensation caveats, and the queue one covers hooks.
- **Smaller.**
  - The `/why` "Installed alone" table is framed like the others, with mono figures.
  - The static hero completion menu at ≤960 px shows only the typed match, clear of `return user.email;`.
  - The manifesto numbers are hidden from heading names.
  - Serial commas are dropped from the module summaries and home copy. The cron summary is reworded so the list stays unambiguous.
  - The ORM meta description is reworded.
- **LAUNCH.md.** Added a `workflow.stop()` deadline, queue hook timing, and the exact SQLite list for `docs/orm.md`.
- **Not taken.**
  - Turning " - " into a dash in the library docs: dashes are banned in site copy, and the library docs are out of scope.
  - Changing search ranking for body-only matches.
  - The Chromium edge artifact under the nav blur.
  - The changelog lead's one-word last line.

Automated, after the fixes. One full run, `sh qa/wip/with-server.sh bun run qa`:
- html: 30 files, 0 errors.
- Links: 2,513 internal and 180 external, 0 broken.
- 60 page loads with 0 problems and 0 overflow at 375.
- Interaction: 0 problems, including the new hover, anchor-landing and copied-state guards. Home JS 4.3 KB gzipped.
- Spelling: 0 unknown words.
- Lighthouse, median of five: 100 in performance, accessibility, best practices and SEO on all 8 pages. LCP 755 to 843 ms, CLS 0, TBT 0 to 40 ms.
- The other session's test processes were running when this run started. LCP stayed at its quiet-machine value of about 755 ms on 7 of 8 pages, so this counts as the full run owed from iteration 8.
- `bun test examples`: 26 pass. `bun run check`: exit 0. `bun run transcripts:check`: match. Postbuild `check-css`: clean.

### Iteration 10 (three critiques, then fixes)

Reports: `qa/critiques/{design,engineer,writing}-iter8.md`. No blockers. Engineering and writing found one minor each in the copy fixed last round. Design found the sixth style in a row that compiled and changed nothing: `--accent-text` equalled `--text`, so seven families of in-text links had no hover.

| Category | Score (iter 9) | Main reason |
| --- | --- | --- |
| Visual design | 9 (9) | Holding |
| Typography | 9 (9) | Holding |
| Color & theming | 9 (9) | Holding |
| Layout & responsiveness | 9 (9) | Holding |
| Interaction & motion | 8.5 (8.5) | In-text links had no hover; search rows ignored the pointer |
| IA & navigation | 9 (9) | Docs scroll-spy lit the wrong entry on 5 of 50 clicks |
| Brand consistency | 8.5 (8) | The copy toast carries the mark, but the pill's rise cancelled the grains' drop |
| Reads as Linear-quality | 9 (9) | Holding |
| Copy voice & clarity | 9 (9) | The SQLite fix grew its card to 120 words |
| Human-sounding | 9 (9) | ", so" count on the workflow page reached the target of 6 |
| Headline & CTA quality | 9 (9) | Holding |
| Technical accuracy | 9 (9) | A nullable column with a SQL default also rebuilds on SQLite (probe) |
| Honesty & proof of claims | 9.5 (9.5) | Holding |
| Code samples | 9 (9) | Holding |
| Quickstart & docs experience | 9 (9) | Every notice now sits below the front matter |
| Trade-offs & objection handling | 9 (9) | Holding |
| Conversion | 8.5 (8.5) | Library work only (LAUNCH.md) |

Fixes:

- **Links.**
  - `--accent-text` is gone; its 19 uses now say `var(--text)`.
  - The seven page-level link rules on `/why`, `/manifesto`, `/modules/workflow` and `/changelog` are deleted, so the global rule owns every link in running text: a 35% underline that turns solid on hover. `.prose` links use the same 35%.
  - Mono links with no underline (the `/why` sizes table, changelog versions) gain an underline on hover.
  - `bun run qa` hovers up to four running-text links on four page templates and fails if colour, underline and underline colour all stay the same.
- **Search.** The pointer moves the same highlight as the arrow keys (`pointermove`, so a list scrolling under a still pointer keeps the keyboard's choice). QA asserts it. On touch screens the arrow-key and Esc hints are hidden, and the placeholder is "Search modules and docs".
- **Copy toast.** The pill now lands in 150 ms, then the grains drop about 6 px one after another, 350 ms in all.
- **Hero.** The completion menu is clamped inside its pane, measured at 375, 768, 1024, 1100 and 1440. At ≤960 it sits at the caret again, one row wide. The decorative hover card is `aria-hidden` and `inert`, so Tab no longer stops on its hidden code.
- **Home.** Section eyebrows are only as wide as their label: 80 to 148 px, down from 1,216.
- **Docs scroll-spy.** The current entry is the last heading above the reading line, and a TOC click marks its own link. `/docs/queue`: 13 of 13 clicks correct.
- **Dead CSS removed:** `.btn-ghost`, the footer's `.faint-link`, and the hover-only reveal of reference copy buttons, which a later rule always overrode. The reference copy hover uses `--surface-hover`, which shows in light mode.
- **Changelog.** A PR title in Title Case is set in sentence case ("Workflow engine major refactor / simplification"). The lead's last line is shortened.
- **Copy.**
  - ORM: the SQLite rule is its own card, "SQLite rebuilds tables for most changes". It now covers SQL-expression defaults: an added column must have a constant default, or allow null with no default. Postgres foreign keys have their own card. The DDL card is down to 70 words.
  - Workflow: "Upgrading with runs in flight" is down to 63 words and names Semola. "Steps have no timeout" puts its remedy last. "Recovery waits for the lease" merges two sentences. "Results are JSON" asks for something a handler can do. The slot card has its own anchor (`#slots`), used by the sleep section.
  - Queue: three sentences over 30 words were split.
  - llms.txt matches the page on SQLite, Postgres, upgrades, `stop()` and compensations.
  - Serial commas are dropped from the remaining noun lists, and the Redis client list says "or". DECISIONS.md now has a Copy section with the rule.
  - The cron summary says what runs where: a handler in-process, or a script with the OS scheduler on Bun.
  - The HTML docs notices say which source wins, like the Markdown ones. The /docs corrections are rendered from the same string as `/docs.md`.
- **Not taken:**
  - Roving tabindex for the package-manager buttons.
  - Full stops on the library's docs leads, which come from the library's front matter.

Automated, after the fixes:
- **Run 1 failed on spelling only:** "capitalised" in a code comment, where the site uses American spelling. Everything else passed, including Lighthouse at 100 in all four categories on all 8 pages.
- **Run 2, after the fix, passed:**
  - html: 30 files, 0 errors.
  - Links: 0 broken.
  - 60 page loads with 0 problems and 0 overflow at 375.
  - Interaction: 0 problems, including the new link-hover and search-pointer guards. Home JS 4.3 KB gzipped.
  - Spelling: 0 unknown words.
  - Lighthouse, median of five: 100 in performance, accessibility, best practices and SEO on all 8 pages. LCP 756 to 903 ms, CLS 0, TBT 9 to 84 ms.
- `bun test examples`: 26 pass. `bun run check`: exit 0. `bun run transcripts:check`: match. Postbuild `check-css`: clean.

### Iteration 11 (three critiques, then fixes)

Reports: `qa/critiques/{design,engineer,writing}-iter9.md`. No blockers. For the first time, design found no style that compiled and changed nothing. Its two site-wide probes came back clean apart from rules meant to do nothing. The worst finding was the same class in script: the docs scroll-spy ran only when a heading crossed a band, so jumps left it stale.

| Category | Score (iter 10) | Main reason |
| --- | --- | --- |
| Visual design | 9 (9) | Holding |
| Typography | 9 (9) | Holding |
| Color & theming | 9 (9) | Holding |
| Layout & responsiveness | 9 (9) | Holding |
| Interaction & motion | 9 (8.5) | Links, search pointer and toast fixed |
| IA & navigation | 8.5 (9) | Scroll-spy stale after Home, End and fast scrolls |
| Brand consistency | 9 (8.5) | The grains visibly drop |
| Reads as Linear-quality | 9 (9) | Holding |
| Copy voice & clarity | 9 (9) | Five cards over 65 words |
| Human-sounding | 9 (9) | Holding |
| Headline & CTA quality | 9 (9) | Holding |
| Technical accuracy | 9.5 (9) | SQLite rule re-probed: 27 of 28 cases match |
| Honesty & proof of claims | 9.5 (9.5) | Holding |
| Code samples | 9 (9) | Holding |
| Quickstart & docs experience | 9 (9) | Holding |
| Trade-offs & objection handling | 9.5 (9) | Holding |
| Conversion | 8.5 (8.5) | Library work only: a LICENSE file and a step timeout would make it 9 |

Fixes:

- **Scroll-spy.**
  - The docs TOC is recomputed on every scroll, at most once a frame: the last heading above the reading line, or at the bottom of the page the last heading on screen.
  - At the top of a fresh load it marks the first entry without reading layout. A TOC click still marks its own link.
  - Wheel scrolling on `/docs/getting-started` gave 0 mismatches in 12 steps; End marks the last entry and Home the first. QA asserts End and Home.
- **Dead-state checks in QA.**
  - `scripts/check-states.ts` adapts the design reviews' two probes. Every hover, focus and active rule, and every class or attribute state rule (`.is-*`, `aria-*`, `[open]`, `[hidden]`), must change a declared property on at least one visible element. It runs on 15 pages at 1440 dark and 375 light.
  - The allowlist covers the four rules that are meant to do nothing.
  - On its first run it also confirmed that the reveal and ledger states are inert with reduced motion by design, so the class pass runs with motion on.
- **Phone menu.** The current section stays at full strength with a 2 px leading bar, and the others step back.
- **Anchored cards.** A card reached by an in-page link flashes its top rule for 1.6 s, so a link to the right-hand card of a row says which one it meant. No flash with reduced motion.
- **Copy toast.** The mark is 29 × 16 px, and a copied command is set in mono.
- **Search.** The two suggestions under "No matches" are buttons that run their query.
- **404.** A suggestion must also be close in its last path segment, so a mistyped `/docs/queue` no longer offers `/docs/otel`. The list has the same spacing as the other blocks.
- **Changelog.** Casing and inline code moved to `src/lib/changelog.ts`, shared with the RSS feed:
  - "Semola" keeps its capital, and hyphenated words are lowered whole ("policy-based").
  - Backticks in PR titles render as code.
- **Copy.**
  - ORM: the SQLite card reads "Added columns must allow null or have a default, and any default must be a constant". It says that adding or dropping a unique or primary-key column rebuilds the table, since renaming one does not, and it ends with what to do. The Postgres card is titled "Postgres drops hand-added foreign-key actions". The DDL card is trimmed.
  - Workflow: "Recovery waits for the lease" and "Runs waiting for a slot spin" are trimmed, and two ambiguous pronouns are fixed.
  - Queue: the 35-word sentence in "Worker errors are silent" is split, and the card is shorter.
  - llms.txt: the SQLite and rename bullets match the page, with no sentence over 30 words.
  - Two remaining serial commas are removed. The cron summary is a noun phrase like the others. The `/modules` meta says "include". DECISIONS.md states the exception: a list keeps the comma when its last item would otherwise attach to the one before.
  - Correction to iteration 10: two queue sentences were split, not three, and the search placeholder is the same on every device.

Automated, after the fixes:
- **Run 1, CPU at 93% from another session's tests.**
  - Lighthouse performance came in at 82 to 99.
  - Two docs pages showed a 1 px layout shift (0.0005).
- **Run 2, after the load dropped.** The shift did not recur, and none of the earlier runs had it.
  - I measured both docs pages with Inter loaded and with it blocked: their layouts are identical to the sub-pixel, so the font swap is not the cause.
  - In isolation the shift showed in 1 of 15 cold loads, only under load.
- **Blocking time was still high, and it was a real regression from this round.**
  - An A/B served two builds, differing only in the docs scroll-spy, and alternated Lighthouse runs between them under the same load. `/docs/queue` measured 175 to 195 ms of TBT with the new script, against 27 to 46 ms with the old one.
  - The cause was reading `window.scrollY` at load, which forced a synchronous layout of the whole page.
  - The script now marks the first entry without reading anything. A hash jump or restored scroll position fires a scroll event, which corrects it.
  - The A/B after the fix: 21 to 49 ms, against 31 to 86 ms for the old script.
  - `scripts/serve.ts` takes a `DIST` folder for this kind of comparison.
- Home measured 75 to 120 ms under the same load, the range of iteration 10's loaded runs. Nothing on home reads layout at load.
- **Run 3, on a quiet machine, passed.** The run started after the other session's tests had been absent for 30 s.
  - html: 0 errors.
  - Links: 0 broken.
  - 60 page loads with 0 problems.
  - Interaction: 0 problems.
  - States: 0 rules that change nothing.
  - Spelling: 0 unknown words. Home JS 4.4 KB gzipped.
  - Lighthouse: 100 in all four categories on all 8 pages. LCP 756 to 872 ms, CLS 0, TBT 5 to 65 ms (`/docs/queue` 10 ms).

### Iteration 12 (three critiques, then fixes)

Reports: `qa/critiques/{design,engineer,writing}-iter10.md`. Every report found no blockers and no majors. Every category except Conversion scored 9 or above, so this is the first iteration that meets the bar on all the categories the site controls. The design review verified the scroll-spy fix in seven scenarios that iteration 11 never tested.

| Category | Score (iter 11) | Main reason |
| --- | --- | --- |
| Visual design | 9 (9) | Holding |
| Typography | 9 (9) | Holding |
| Color & theming | 9 (9) | One hover invisible in light |
| Layout & responsiveness | 9 (9) | Holding |
| Interaction & motion | 9 (9) | Card flash weak on in-page clicks |
| IA & navigation | 9 (8.5) | Spy correct; current entry sometimes out of its box |
| Brand consistency | 9 (9) | Holding |
| Reads as Linear-quality | 9 (9) | Holding |
| Copy voice & clarity | 9 (9) | llms.txt disagreed with the page on `stop()` |
| Human-sounding | 9 (9) | Holding |
| Headline & CTA quality | 9 (9) | RSS showed raw backticks |
| Technical accuracy | 9.5 (9.5) | SQLite rule re-probed on the new wording: 37 of 38 cases match, and the 38th needs a cast |
| Honesty & proof of claims | 9.5 (9.5) | Holding |
| Code samples | 9 (9) | Holding |
| Quickstart & docs experience | 9 (9) | Holding |
| Trade-offs & objection handling | 9.5 (9.5) | Holding |
| Conversion | 8.5 (8.5) | Library work only: a LICENSE file and a step timeout would make it 9 |

Fixes:

- **Docs sidebar and TOC keep the current link in view.** Both scroll inside their own box, and neither ever scrolled itself.
  - When the spy moves the current entry outside the TOC's visible part, the TOC box scrolls it to the middle. Only the box scrolls, never the window.
  - The sidebar centres the current page's link once, in a frame after `load`, so the load still reads no layout.
  - Both boxes fade at their edges. The fades sit in the padding, so a list that fits is never faded.
  - QA asserts it at 1280 × 720: `/docs/extra` loads with its sidebar link in view, and on `/docs/cron` End and Home leave the current TOC link in view.
  - The first QA run caught my own mistake: the sidebar has a hidden phone copy of the list, which was matched first. The script now looks only in the desktop list.
- **Anchored cards.** An in-page link to a card now shows the card before the jump.
  - The card lands at nav + 24 px like every other anchor (it was 10 px off) and is fully visible while the flash plays.
  - Clicking the same link again replays the flash, since the hash does not change.
  - QA clicks `#slots` on `/modules/workflow` twice and checks that the card is shown and flashing each time.
  - `.rule` is out of the flash selector, because no guarantee has an id. On `/modules/api`, "See Output is checked, not stripped" now goes to that card, not to the section.
- **Search.** The "No matches" buttons hover one step toward the text colour, so the change is visible in both themes. Before this, the hover used a translucent overlay that disappeared over their opaque fill.
- **RSS.** The feed uses the page's `entryHtml`, so inline code renders there too. Iteration 11 claimed this but only shared the casing. QA checks the feed for `c.header()` as code and for no raw backticks. One Title Case entry the rule cannot reach safely gets a fixed title ("String builder for cron job expressions").
- **Copy.**
  - ORM, SQLite card: a view on the table makes the rebuild fail, so the card ends "In each later `up.sql` that uses `__semola_tmp`, drop views on the table first and re-add your SQL after." The card is now 79 words, over the 65 guide. I kept it, because the alternative is a remedy that fails on views.
  - ORM, DDL card: "Build those with `psql` before migrating. If the ORM also declares one, make its line in `up.sql` `CREATE INDEX IF NOT EXISTS`." The card is 70 words.
  - llms.txt carries both ORM changes. The `stop()` bullet now matches the page: runs are due again "as soon as their steps settle".
  - Workflow, recovery card: "Pass the signal to every await, or a step that never settles holds `stop()` forever."
  - The serial-comma rule now covers verb-phrase lists, and four were fixed (home, the queue lead, and two in getting started). The /why meta lost its serial comma. The `/modules` meta reads "Semola's modules cover …".
- **LAUNCH.md** records three library follow-ups from this review: views break SQLite rebuilds, `dbDefault(null)` on NOT NULL, and no `IF NOT EXISTS` on generated indexes.

Not taken: identifiers without backticks in PR titles stay plain text (design N3), the mobile TOC has no current state (N4), and typo tolerance in search (N5).

Automated, after the fixes:
- Type-check passes. `bun test examples`: 26 pass. Transcripts match.
- QA without Lighthouse passed. html: 0 errors. Links: 0 broken. 60 page loads with 0 problems. Interaction: 0 problems, including the new checks. States: 0 rules that change nothing. Spelling: 0 unknown words. Home JS 4.6 KB gzipped.
- The full QA run on a quiet machine passed. Lighthouse scored 100 in all four categories on all 8 pages, with LCP 755 to 872 ms, CLS 0 and TBT 4 to 35 ms. Running the sidebar step after `load` added no blocking time (`/docs/queue` 7 ms, `/docs/api` 30 ms).

### Iteration 13 (three critiques, then fixes)

Reports: `qa/critiques/{design,engineer,writing}-iter11.md`. This round did not hold the bar. The new edge fade dimmed the phone docs bar, and three of iteration 12's fixes worked only in the case their QA check tested. The exit count restarts.

| Category | Score (iter 12) | Main reason |
| --- | --- | --- |
| Visual design | 9 (9) | Holding |
| Typography | 9 (9) | Holding |
| Color & theming | 9 (9) | Suggestion hover fixed |
| Layout & responsiveness | 8.5 (9) | Desktop fade also applied to the phone docs bar |
| Interaction & motion | 8.5 (9) | Flash replay only within 1.6 s; TOC follow fought the wheel and Tab |
| IA & navigation | 9 (9) | TOC and sidebar current link always in view |
| Brand consistency | 9 (9) | Holding |
| Reads as Linear-quality | 8.5 (9) | The two above |
| Copy voice & clarity | 9 (9) | DDL card remedy was a chain of pronouns |
| Human-sounding | 9 (9) | Holding |
| Headline & CTA quality | 9.5 (9) | RSS code and the 0.5.3 title fixed |
| Technical accuracy | 9.5 (9.5) | All of iteration 12's copy re-probed and holding |
| Honesty & proof of claims | 9.5 (9.5) | Holding |
| Code samples | 9 (9) | Holding |
| Quickstart & docs experience | 9 (9) | Holding |
| Trade-offs & objection handling | 9 (9.5) | SQLite remedy failed for triggers |
| Conversion | 8.5 (8.5) | Library work only |

Fixes:

- **Phone docs bar.** The edge fade is off at 860 px and below, where the sidebar is the "Docs / Queue" bar. QA asserts there is no mask at 375 px.
- **Card flash replay.** A second click on the same link restarts the flash by resetting its animation. Before this, the replay restarted only a flash that was still running. QA now waits 2 s before the second click and requires a flash under 300 ms old.
- **The TOC no longer fights the reader.**
  - It follows the page only while the pointer is not over it, focus is not in it, and it has not been wheeled, dragged, touched or keyed in the last 1.5 s.
  - `overscroll-behavior: contain` keeps the wheel in the box at its ends.
  - The follow is a smooth scroll, or instant with reduced motion.
  - QA wheels 40 ticks over the TOC on `/docs/cron` and fails on any jump back. It also tabs from "Edit this page" into the TOC and requires the focused link to be in view.
- **Focus clear of the fades.** `scroll-padding-block` matches the boxes' padding, and links draw their focus ring inside. A Tab walk through both boxes on `/docs/cron` at 1280 × 720 kept every focused link at least 39 px from the box edge, against a 32 px fade. The QA in-view checks now require the link to be clear of the fade, not just inside the box.
- **SQLite copy.**
  - The rule and the remedy are now two cards. "SQLite rebuilds tables for most changes" (69 words) ends "Search each later `up.sql` and `down.sql` for `__semola_tmp`."
  - The new card, "Views and triggers block SQLite rebuilds" (54 words), says that a rebuild fails on a view or trigger that mentions the table, that the runner splits SQL inside a trigger's `BEGIN … END`, and that triggers go in after migrating, with `db.$raw.unsafe()`.
  - llms.txt says the same, in three sentences.
- **DDL card.** "Build those indexes with `psql` before migrating. If the ORM also declares one, add `IF NOT EXISTS` to its line in `up.sql`." The card is 70 words. The llms.txt bullet is two sentences, with "before migrating" and the SQL as code.
- **Other copy.**
  - /why counts "stable releases tagged on GitHub". npm has one more, 0.2.0, which was never tagged.
  - The cron summary reads "Cron schedules that run a handler in-process, or a script through the OS scheduler on Bun."
- **LAUNCH.md.** The trigger splitter and down.sql rebuilds are added as library follow-ups.

Automated, after the fixes:
- Type-check passes. `bun test examples`: 26 pass. Transcripts match.
- QA without Lighthouse passed:
  - html: 0 errors.
  - Links: 0 broken.
  - 60 page loads with 0 problems.
  - Interaction: 0 problems, including the stricter checks.
  - States: 0 rules that change nothing.
  - Spelling: 0 unknown words.
- **Probes confirm that the checks exercise the behaviour.**
  - The wheel over the TOC moved it 120, 240, 360, 480 and then held at its end, 539, with the page at scrollY 0.
  - The late second click flashed (`qa/wip/iter12/slots-click2-late.png`).
- The full QA run on a quiet machine passed. Lighthouse scored 100 in all four categories on all 8 pages, with LCP 755 to 870 ms, CLS 0 and TBT 0 to 27 ms.

### Iteration 14 (three critiques, then fixes)

Reports: `qa/critiques/{design,engineer,writing}-iter12.md`. Every iteration-11 finding is verified fixed. One of those fixes caused a new Major: the wheel containment added for the TOC swallowed the wheel over any sidebar or TOC that fits its box. That happens on every wide screen. QA only tested a box that overflows.

| Category | Score (iter 13) | Main reason |
| --- | --- | --- |
| Visual design | 9 (9) | Holding |
| Typography | 9 (9) | Holding |
| Color & theming | 9 (9) | Holding |
| Layout & responsiveness | 9 (8.5) | Phone docs bar fixed |
| Interaction & motion | 8 (8.5) | Wheel dead over docs boxes that fit |
| IA & navigation | 9 (9) | Holding |
| Brand consistency | 9 (9) | Holding |
| Reads as Linear-quality | 8.5 (8.5) | The wheel, and the TOC not catching up after touch |
| Copy voice & clarity | 9 (9) | SQLite remedy narrowed by the split; llms.txt bullet 115 words |
| Human-sounding | 9.5 (9) | Holding |
| Headline & CTA quality | 9.5 (9.5) | Holding |
| Technical accuracy | 9.5 (9.5) | Holding |
| Honesty & proof of claims | 9.5 (9.5) | Holding |
| Code samples | 9 (9) | Holding |
| Quickstart & docs experience | 9 (9) | Holding |
| Trade-offs & objection handling | 9 (9) | Plain DROP TRIGGER fails on a fresh database |
| Conversion | 8.5 (8.5) | Library work only |

Fixes:

- **Wheel over the docs boxes.**
  - `overscroll-behavior: contain` is gone. Removing it was enough to stop the TOC jumping back, since the follow already stands down while the pointer is over the TOC.
  - QA wheels over the sidebar and the TOC on `/docs/queue` at 1920 × 950 and requires the page to scroll.
- **The TOC on touch, and after the reader lets go.**
  - Hover is tracked from mouse pointers only, because touch browsers keep `:hover` after a tap.
  - Focus counts only when it is keyboard focus (`:focus-visible`), so a tapped or clicked link does not hold the follow off.
  - A follow that was held back runs on the next scroll frame once the reader leaves the TOC alone.
  - Probes:
    - On a touch screen at 1440 × 790, after tapping a TOC link, the current entry stayed in view in all 40 scroll positions (47 of 70 were hidden before).
    - With a mouse resting on the TOC through 22 PageDowns, the TOC stayed put. One wheel tick after the mouse left, it caught up.
- **The TOC's keyboard focus ring** is rounded, like the sidebar's.
- **ORM cards.**
  - The two SQLite cards now share a row. The DDL card is paired with the Postgres card.
  - "SQLite rebuilds tables for most changes" (72 words) ends: "Re-add that SQL after the `__semola_tmp` lines in each later `up.sql` and `down.sql`."
  - "Views and triggers block SQLite rebuilds" (69 words) now covers four points:
    - Only a view, or a trigger on another table, blocks a rebuild.
    - Drop them with `DROP … IF EXISTS`, so a fresh database replaying the history still migrates.
    - The runner splits "at semicolons", not "at every semicolon".
    - After every migrate or rollback, run `CREATE TRIGGER IF NOT EXISTS` with `db.$raw.unsafe()`.
- **llms.txt.** The SQLite bullet is split into two, matching the cards. The index bullet gives the reason ("Postgres refuses `CREATE INDEX CONCURRENTLY` inside one") and formats `psql` as code.
- **/changelog meta.** It now reads "Every stable semola release tagged on GitHub", matching /why.
- **LAUNCH.md** adds three library follow-ups: `migrations create --empty`, rebuilds that re-create their own views and triggers, and a note in `docs/orm.md` on editing generated migrations.

Not taken: the window scroll when Tab enters the TOC from the bottom of a page, which is the browser's default (design nit). The `/why` lead's last line.

Automated, after the fixes:
- Type-check passes. `bun test examples`: 26 pass. Transcripts match.
- QA without Lighthouse passed. Interaction: 0 problems, including the new wide-screen wheel check.
- The full QA run on a quiet machine passed. Lighthouse scored 100 in all four categories on all 8 pages, with LCP 755 to 878 ms, CLS 0 and TBT 2 to 27 ms.

### Iteration 15 (three critiques, then fixes; the last iteration)

Reports: `qa/critiques/{design,engineer,writing}-iter13.md`. No blockers and no majors in any report. Every category except Conversion scored 9 or above, so the site meets the bar this round. It did not meet it in iteration 14, so the loop ends at its 15-iteration limit with one passing iteration, not the two in a row the exit rule asks for.

| Category | Score (iter 14) | Main reason |
| --- | --- | --- |
| Visual design | 9 (9) | Holding |
| Typography | 9 (9) | Holding |
| Color & theming | 9 (9) | Holding |
| Layout & responsiveness | 9 (9) | Holding |
| Interaction & motion | 9 (8) | Wheel fixed; TOC stale with a resting pointer after End |
| IA & navigation | 9 (9) | Holding |
| Brand consistency | 9 (9) | Holding |
| Reads as Linear-quality | 9 (8.5) | "I'd ship it as it is" |
| Copy voice & clarity | 9.5 (9) | All round-12 findings fixed |
| Human-sounding | 9.5 (9.5) | Holding |
| Headline & CTA quality | 9.5 (9.5) | Holding |
| Technical accuracy | 9.5 (9.5) | Holding |
| Honesty & proof of claims | 9.5 (9.5) | Holding |
| Code samples | 9 (9) | Holding |
| Quickstart & docs experience | 9 (9) | Holding |
| Trade-offs & objection handling | 9 (9) | SQLite remedy did not cover foreign-key actions |
| Conversion | 8.5 (8.5) | Library work only: a LICENSE file and a workflow step timeout |

Fixes, after the last critique, so no reviewer has checked them:

- **TOC with a resting pointer.** The TOC is sticky, so a pointer left on it stays over it while the page scrolls.
  - The follow now treats the mouse as using the TOC only while it moves: wheel, drag, touch, a key or mouse movement in the last 1.5 s, or keyboard focus.
  - A held-back follow runs on a timer, or when keyboard focus leaves, instead of waiting for another scroll.
  - A follow under way stops where it is when the mouse arrives.
  - Probes on `/docs/cron` at 1280 × 720:
    - With the pointer resting on the TOC, the current entry is still held 0.4 s after End and in view by 2.4 s.
    - The follow moved 0 px after the mouse entered.
    - On touch, the current entry was in view in 40 of 40 positions.
  - QA now presses End with the pointer resting on the TOC.
- **ORM cards.**
  - "SQLite rebuilds tables for most changes" now ends: "In each later `up.sql` and `down.sql` that rebuilds the table, re-add indexes after the `__semola_tmp` lines and foreign-key actions inside the `CREATE TABLE` of `__semola_tmp`." SQLite has no `ADD CONSTRAINT`, so an `ON DELETE` action can only go there. The card is 82 words.
  - "Views and triggers block SQLite rebuilds" (72 words) now names `apply` and `rollback`, the real commands, and adds "writes in between skip it". "When a view or another table's trigger refers to the rebuilt table" loses two commas. `BEGIN … END` no longer breaks across lines at 375 px.
  - `DECISIONS.md` records the exception: the three ORM migration cards may run to about 85 words. Any other card over 65 needs a reason.
- **llms.txt** carries both card changes. The trigger bullet is now four sentences, none over 30 words.

Not taken: the focus ring covering the current entry's rail in the TOC (design nit).

Automated, after the fixes:
- Type-check passes. `bun test examples`: 26 pass. Transcripts match.
- QA without Lighthouse passed. Interaction: 0 problems, including the resting-pointer check.
- **Full QA with Lighthouse (run 3 of this iteration).** Every check passed except performance, which scored 99 on `/`, `/modules/workflow` and `/docs/getting-started`; every other score was 100.
  - The machine was under load at the time (59% CPU from a Defender scan, WSL and the search indexer).
  - CLS 0 and LCP 770 to 878 ms on all 8 pages.
  - An A/B against the iteration-14 build, under the same load, showed the TBT following the CPU load rather than the build: script evaluation was the same in both. The pages that dipped include two that do not load the changed script.
  - The owner asked to stop waiting for a quiet machine, so no clean run was taken after this.

## Final status

- **Audit loop.** It ran to its 15-iteration limit. The last round, iteration 15, had no blockers and no majors, and every category the site controls scored 9 or above. Its post-critique fixes are verified by QA and probes, but no reviewer has checked them.
- **Exit rule not met.** It asks for two passing iterations in a row; iteration 14 did not pass, and Conversion stays at 8.5. Conversion is gated on the library: a LICENSE file and a workflow step timeout (LAUNCH.md).
- **QA video.** `qa/semola-e2e-qa.mp4` was recorded from the final build: 4:36, 1920 × 1080, H.264, 9 chapters. Two of its selectors had gone stale (the phone menu button, and a second `<footer>` on docs pages) and are fixed.
- **Not regenerated after the final changes:** the screenshots in `qa/screenshots/`. Run `bun run screenshots` to refresh them.

## Owner feedback, round 1 (after the audit loop)

The owner reviewed the running site and asked for a more confident, product-first site. Changes:
- **Install.** `bun add semola` everywhere, without `--exact`: 0.x ranges never cross a minor version. The home page shows one command, not four package-manager tabs.
- **Interactive code.** Code samples show real compiler types on hover, focus or tap, through Shiki twoslash compiled against the installed `semola`. This replaces the scripted hero slideshow. Popup script: 1.1 KB gzipped.
- **Home page.**
  - A cross-module "Toolkit" section (route, ORM, workflow, queue, pub/sub in one file) replaces the API-only types section.
  - A new animated crash-and-resume diagram.
  - The runtimes section reads "Optimized for Bun. Not tied to it."
  - "Four reasons you might wait" is gone.
- **Modules.**
  - All 17 modules have a page at `/modules/<name>`, from one template with a glyph, a spec panel, highlights, examples and related modules.
  - The limits sections and the workflow guarantees cards are gone. The module cards are redesigned with the same glyphs.
- **Removed site-wide.** Build and provenance notes ("captured", "at build time", "checked in CI"), maintainer and contributor details, the alternatives sections on /why, and the limits bullets in llms.txt.
- **Docs.** `docs/index.md` and `docs/api.md` are fixed at the source (no runtime dependencies; OpenAPI needs Standard JSON Schema). The corrections notices and `md-notice.ts` are removed.
- **Changelog.** The timeline groups entries under New, Improved and Fixed badges with a legend, behind a custom, keyboard-accessible module filter.
- **Checks.**
  - QA without Lighthouse passed: 43 pages, 0 HTML errors, 0 broken links, 0 interaction problems, 0 dead states, 0 unknown words, home JS 5.3 KB gzipped.
  - `bun test examples`: 31 pass.
  - Lighthouse on `/`, `/modules/api`, `/modules/cron` and `/changelog`: performance 100, TBT 0 ms.
