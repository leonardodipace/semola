// Pulls live facts at build time: GitHub stars, latest npm version, release
// history. On GitHub Actions pushes and the daily run it fails the build if any
// source is unreachable; locally, on pull requests and on Cloudflare Workers
// Builds it keeps the committed
// src/data/live.json instead, so a build works offline or without a GitHub
// token (60 requests an hour). Warns when
// the installed semola is not the latest release, so the samples get bumped
// and checked against what `bun add semola` installs. Set
// REQUIRE_LATEST_SEMOLA=1 to make that a failure.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const REPO = "leonardodipace/semola";
const liveFile = join(root, "src/data/live.json");
const checkInstalled = (latest: string) => {
  const installed = JSON.parse(readFileSync(join(root, "node_modules/semola/package.json"), "utf8")).version;
  if (installed === latest) return;
  const message = `installed semola ${installed} but npm latest is ${latest}. Run \`bun add semola@${latest}\` and fix any sample that breaks.`;
  if (process.env.REQUIRE_LATEST_SEMOLA) fatal(message);
  // On GitHub Actions this shows as a warning annotation on the run.
  console.warn(process.env.GITHUB_ACTIONS ? `::warning title=semola is behind npm::${message}` : `fetch-live: ${message}`);
};
const fail = (message: string): never => {
  // Only GitHub Actions builds of main fail here: they have a token, and the daily run
  // there is what keeps live data fresh. Local builds, pull requests and Cloudflare
  // Workers Builds (whose shared IPs often hit GitHub's anonymous rate limit) keep the
  // committed file.
  const fallback = !process.env.GITHUB_ACTIONS || process.env.GITHUB_EVENT_NAME === "pull_request";
  if (fallback && existsSync(liveFile)) {
    const warning = `fetch-live: ${message}. Keeping the committed src/data/live.json (GitHub Actions on main fails here instead).`;
    // On a pull request run, also annotate the run so the stale data is visible on the PR.
    if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Stale live data::${warning}`);
    else console.warn(warning);
    // The version check still runs, against the last npm version the committed file saw.
    checkInstalled(JSON.parse(readFileSync(liveFile, "utf8")).npm.latest);
    process.exit(0);
  }
  return fatal(message);
};
const fatal = (message: string): never => {
  console.error(`fetch-live: ${message}`);
  process.exit(1);
};

const githubHeaders: Record<string, string> = {
  accept: "application/vnd.github+json",
  "user-agent": "semola-site-build",
};
const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
if (token) githubHeaders.authorization = `Bearer ${token}`;

const getJson = async (url: string, headers: Record<string, string> = {}) => {
  const response = await fetch(url, { headers }).catch((error: Error) => fail(`${url}: ${error.message}`));
  // Rate limits, a rejected token and server errors fall back where allowed. Anything
  // else (a wrong URL) is a bug and always fails.
  const outage = [401, 403, 429].includes(response.status) || response.status >= 500;
  if (!response.ok) (outage ? fail : fatal)(`${url}: HTTP ${response.status}`);
  return response.json();
};

const repo = await getJson(`https://api.github.com/repos/${REPO}`, githubHeaders);
const npm = await getJson("https://registry.npmjs.org/semola");
const releases: Array<Record<string, unknown>> = [];
for (let page = 1; ; page++) {
  const batch = await getJson(`https://api.github.com/repos/${REPO}/releases?per_page=100&page=${page}`, githubHeaders);
  releases.push(...batch);
  if (batch.length < 100) break;
}

const latest: string = npm["dist-tags"].latest;
checkInstalled(latest);
if (typeof repo.stargazers_count !== "number") fatal("GitHub response has no stargazers_count");
if (releases.length === 0) fatal("no GitHub releases found");

// Release notes are GitHub's generated "What's Changed" lists. Keep entries a
// user of the package cares about; drop the repo's own tooling and website.
const INTERNAL = [/apps\/docs/i, /^add skills$/i, /\bbuild skill\b/i, /github workflow/i, /code-review/i, /docs (homepage|landing)/i, /marketing website/i, /switch (to )?(static )?search/i, /composition ui/i, /deploy via/i, /seo metadata/i, /^docs?[:(]/i, /^chore/i, /^merge pull request/i, /^(improve|update|split) readme\b/i, /claude\.md/i, /^(fix )?pipeline$/i, /fumadocs/i, /documentation website/i, /^add ci workflow\b/i, /^add .*\btest coverage\b/i, /^(add|enforce|configure|update|upgrade)\b.*\bbiome\b/i, /code scanning/i, /^bump next/i, /^add logo$/i, /automated (npm publishing|releases)/i, /switch actions/i, /^upgrade to bun/i, /actions to v\d/i, /beta releases/i, /^switch to typescript v\d/i, /\bin internal modules$/i, /tests after bun/i];

const MODULES = ["api", "queue", "pubsub", "cron", "workflow", "redis", "orm", "cache", "policy", "i18n", "schema", "errors", "logging", "otel", "prompts", "cli", "extra"];

const moduleOf = (title: string) => {
  const scoped = title.match(/^\w+\((\w+)\)/);
  if (scoped && MODULES.includes(scoped[1]!.toLowerCase())) return scoped[1]!.toLowerCase();
  const named = title.match(/semola\/(\w+)/);
  if (named && MODULES.includes(named[1]!)) return named[1]!;
  const lower = title.toLowerCase();
  for (const name of ["workflow", "openapi", "queue", "orm", "sqlite", "postgres", "pubsub", "cron", "redis", "schema", "otel", "cli", "api", "sse", "migration", "cache", "policy", "i18n", "logging", "prompts", "errors"]) {
    if (new RegExp(`\\b${name}\\b`).test(lower)) {
      if (name === "openapi" || name === "sse") return "api";
      if (name === "sqlite" || name === "postgres" || name === "migration") return "orm";
      return name;
    }
  }
  // Release titles that name a feature but not its module.
  const hints: [RegExp, string][] = [
    [/\b(indexes|checks|cursor based pagination|distinct query|connection pooling|fk resolution|recursive queries|where clauses|transaction|relation filtering|bun\.sql)\b/, "orm"],
    [/\bretry (v2|pattern)\b/, "extra"],
    [/\bc\.(json|header)\b|definesseroute|\bcontext\b|middlewares|strict object typing/, "api"],
    [/partition-level concurrency|step-level fail|listworkflows/, "workflow"],
    [/background jobs/, "queue"],
    [/pub\/sub/, "pubsub"],
    [/notfounderror/, "errors"],
  ];
  return hints.find(([pattern]) => pattern.test(lower))?.[1] ?? null;
};

const kindOf = (title: string) => {
  if (/^fix(es|ed)?\b(?!-)/i.test(title)) return "fixed";
  if (/^feat|^add\b|^introduce|^support\b|^new\b/i.test(title)) return "added";
  return "changed";
};

const clean = (title: string) =>
  title
    .replace(/^(feat|fix|refactor|perf|chore|docs)\b(\([^)]*\))?:?\s*/i, "")
    .replace(/^./, (first) => first.toUpperCase());

const changelog = releases
  .filter((release) => !release.draft && !release.prerelease)
  .map((release) => {
    const body = String(release.body ?? "");
    const entries = [...body.matchAll(/^\* (.+?) by @([\w-]+(?:\[bot\])?) in (https:\/\/github\.com\/\S+\/pull\/(\d+))\s*$/gm)]
      .map(([, title, author, url, number]) => ({ title: title!.trim(), author: author!, url: url!, number: Number(number) }))
      .filter((entry) => {
        // Dependency bumps only. Other bots, such as claude[bot], open real changes.
        const dependencyBot = /^(dependabot|renovate)\[bot\]$/.test(entry.author);
        if (dependencyBot) console.log(`fetch-live: left out of the changelog: #${entry.number} ${entry.title} (${entry.author})`);
        return !dependencyBot;
      })
      .filter((entry) => {
        const internal = INTERNAL.some((pattern) => pattern.test(entry.title));
        // Logged so a user-facing change caught by a broad pattern is visible in the build.
        if (internal) console.log(`fetch-live: left out of the changelog: #${entry.number} ${entry.title}`);
        return !internal;
      })
      .map((entry) => ({ ...entry, text: clean(entry.title), kind: kindOf(entry.title), module: moduleOf(entry.title) }));
    const fullChangelog = body.match(/\*\*Full Changelog\*\*: (\S+)/)?.[1] ?? null;
    return {
      version: String(release.tag_name).replace(/^v/, ""),
      date: String(release.published_at).slice(0, 10),
      url: String(release.html_url),
      compareUrl: fullChangelog,
      entries,
    };
  });

const contributorList: Array<{ login: string; contributions: number; type: string; html_url: string }> = await getJson(
  `https://api.github.com/repos/${REPO}/contributors?per_page=100`,
  githubHeaders,
);
const contributors = contributorList
  .filter((person) => person.type === "User")
  .map((person) => ({ login: person.login, commits: person.contributions, url: person.html_url }));
if (contributors.length === 0) fatal("no contributors returned");

const live = {
  fetchedAt: new Date().toISOString(),
  repo: {
    fullName: REPO,
    url: `https://github.com/${REPO}`,
    stars: repo.stargazers_count,
    license: repo.license?.spdx_id ?? null,
    createdAt: repo.created_at,
  },
  npm: {
    latest,
    publishedAt: npm.time[latest],
    versionCount: Object.keys(npm.versions).length,
    // SLSA provenance published with the tarball; `npm audit signatures` checks it.
    provenance: Boolean(npm.versions[latest]?.dist?.attestations?.provenance),
  },
  stableReleaseCount: changelog.length,
  contributors,
  changelog,
};

await Bun.write(liveFile, `${JSON.stringify(live, null, 2)}\n`);
console.log(`fetch-live: ${latest}, ${repo.stargazers_count} stars, ${changelog.length} releases`);
