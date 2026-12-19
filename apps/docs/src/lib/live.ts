// Fetched once per build: stars from GitHub, the latest version from npm and
// the changelog from GitHub releases. A failed request fails the build. Set
// GITHUB_TOKEN to avoid GitHub's anonymous rate limit (60 requests an hour).
import { readFileSync } from "node:fs";
import { fromSite } from "./paths";

const REPO = "leonardodipace/semola";
const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
const github = { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}) };

const getJson = async (url: string, headers: Record<string, string> = {}) => {
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
};

const releases: Array<Record<string, unknown>> = [];
for (let page = 1; ; page++) {
  const batch = await getJson(`https://api.github.com/repos/${REPO}/releases?per_page=100&page=${page}`, github);
  releases.push(...batch);
  if (batch.length < 100) break;
}
const [repo, npm] = await Promise.all([getJson(`https://api.github.com/repos/${REPO}`, github), getJson("https://registry.npmjs.org/semola")]);
const latest: string = npm["dist-tags"].latest;

// Release notes are GitHub's generated "What's Changed" lists. Keep entries a
// user of the package cares about; drop the repo's own tooling and website.
const INTERNAL = [/apps\/docs/i, /^add skills$/i, /\bbuild skill\b/i, /github workflow/i, /code-review/i, /docs (homepage|landing)/i, /marketing website/i, /switch (to )?(static )?search/i, /composition ui/i, /deploy via/i, /seo metadata/i, /^docs?[:(]/i, /^chore/i, /^merge pull request/i, /^(improve|update|split) readme\b/i, /claude\.md/i, /^(fix )?pipeline$/i, /fumadocs/i, /documentation website/i, /^add ci workflow\b/i, /^add .*\btest coverage\b/i, /^(add|enforce|configure|update|upgrade)\b.*\bbiome\b/i, /code scanning/i, /^bump next/i, /^add logo$/i, /automated (npm publishing|releases)/i, /switch actions/i, /^upgrade to bun/i, /actions to v\d/i, /beta releases/i, /^switch to typescript v\d/i, /\bin internal modules$/i, /tests after bun/i];

// The subpaths the installed package exports: api, queue, orm and the rest.
const pkg = JSON.parse(readFileSync(fromSite("node_modules", "semola", "package.json"), "utf8")) as { exports: Record<string, unknown> };
const MODULES = Object.keys(pkg.exports).filter((key) => key !== ".").map((key) => key.slice(2));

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
      // Dependency bumps only. Other bots, such as claude[bot], open real changes.
      .filter((entry) => !/^(dependabot|renovate)\[bot\]$/.test(entry.author))
      .filter((entry) => !INTERNAL.some((pattern) => pattern.test(entry.title)))
      .map((entry) => ({ ...entry, text: clean(entry.title), kind: kindOf(entry.title), module: moduleOf(entry.title) }));
    return {
      version: String(release.tag_name).replace(/^v/, ""),
      date: String(release.published_at).slice(0, 10),
      url: String(release.html_url),
      compareUrl: body.match(/\*\*Full Changelog\*\*: (\S+)/)?.[1] ?? null,
      entries,
    };
  });

export const live = {
  repo: { url: `https://github.com/${REPO}`, stars: repo.stargazers_count as number },
  npm: {
    latest,
    publishedAt: npm.time[latest] as string,
    // SLSA provenance published with the tarball; `npm audit signatures` checks it.
    provenance: Boolean(npm.versions[latest]?.dist?.attestations?.provenance),
  },
  changelog,
};
