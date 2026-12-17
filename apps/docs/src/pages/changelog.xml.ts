import type { APIRoute } from "astro";
import live from "../data/live.json";
import { entryHtml, groupEntries } from "../lib/changelog";
import { SITE } from "../lib/site";

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const GET: APIRoute = () => {
  const items = live.changelog
    .filter((release) => release.entries.length > 0)
    .map((release) => {
      const list = groupEntries(release.entries)
        .map((group) => {
          const lines = group.entries
            .map((entry) => `<li>${entry.module ? `<code>${escape(entry.module)}</code> ` : ""}${entryHtml(entry.text)} (<a href="${entry.url}">#${entry.number}</a>)</li>`)
            .join("");
          return `<h3>${group.label}</h3><ul>${lines}</ul>`;
        })
        .join("");
      return `    <item>
      <title>semola ${release.version}</title>
      <link>${SITE.url}/changelog#v${release.version}</link>
      <guid isPermaLink="false">semola-${release.version}</guid>
      <pubDate>${new Date(`${release.date}T12:00:00Z`).toUTCString()}</pubDate>
      <description>${escape(`${list}<p><a href="${release.url}">Release notes on GitHub</a></p>`)}</description>
    </item>`;
    })
    .join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Semola changelog</title>
    <link>${SITE.url}/changelog</link>
    <atom:link href="${SITE.url}/changelog.xml" rel="self" type="application/rss+xml" />
    <description>New features, improvements and fixes in each semola release.</description>
    <language>en</language>
    <lastBuildDate>${new Date(live.npm.publishedAt).toUTCString()}</lastBuildDate>
${items}
  </channel>
</rss>
`;
  return new Response(xml, { headers: { "Content-Type": "application/rss+xml; charset=utf-8" } });
};
