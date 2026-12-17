// Renders one 1200x630 Open Graph image per built page, from the page's own
// og:title and description, so every page gets a card that matches its copy.
import { Resvg } from "@resvg/resvg-js";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import satori from "satori";

// Longer titles get a smaller size so they fit in two or three lines.
const shorten = (text: string) => {
  if (text.length <= 125) return text;
  let cut = text.lastIndexOf(" ", 122);
  if (cut <= 0) cut = 122;
  return `${text.slice(0, cut).replace(/[,.;:]$/, "")}…`;
};

const titleSize = (title: string) => {
  if (title.length > 70) return 50;
  if (title.length > 40) return 58;
  return 68;
};

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
const font = (path: string) => readFileSync(join(root, "node_modules", path));
const fonts = [
  { name: "Inter", data: font("@fontsource/inter/files/inter-latin-400-normal.woff"), weight: 400 as const, style: "normal" as const },
  { name: "Inter", data: font("@fontsource/inter/files/inter-latin-600-normal.woff"), weight: 600 as const, style: "normal" as const },
  { name: "JetBrains Mono", data: font("@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff"), weight: 400 as const, style: "normal" as const },
];

// sRGB equivalents of the dark theme tokens (satori does not parse OKLCH).
const color = { bg: "#0b0c0e", line: "#24262a", text: "#f4f5f7", text2: "#9a9ea6", text3: "#7c8087", accent: "#f4f5f7" };
// The project logo (logo.png at the repository root).
const logo = `data:image/png;base64,${readFileSync(join(root, "..", "..", "logo.png")).toString("base64")}`;

const decode = (text: string) =>
  text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const meta = (html: string, key: string) => {
  const match = html.match(new RegExp(`<meta[^>]+(?:property|name)="${key}"[^>]+content="([^"]*)"`)) ?? html.match(new RegExp(`<meta[^>]+content="([^"]*)"[^>]+(?:property|name)="${key}"`));
  return match ? decode(match[1]!) : undefined;
};

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "_astro" || name === "og" ? [] : walk(path);
    return name.endsWith(".html") ? [path] : [];
  });

const labelOf = (path: string) => {
  if (path.startsWith("/docs")) return "Documentation";
  const module = path.match(/^\/modules\/(\w+)/)?.[1];
  if (module) return `semola/${module}`;
  return "semo.la";
};

type Node = { type: string; props: Record<string, unknown> };
const h = (type: string, style: Record<string, unknown>, children?: unknown, extra: Record<string, unknown> = {}): Node => ({
  type,
  props: { style, children, ...extra },
});

const card = (title: string, description: string, label: string) =>
  h(
    "div",
    {
      width: 1200,
      height: 630,
      display: "flex",
      flexDirection: "column",
      padding: "64px 80px 56px",
      background: color.bg,
      backgroundImage: `radial-gradient(900px 420px at 92% -10%, rgba(255, 255, 255, 0.06), rgba(255, 255, 255, 0) 70%)`,
      fontFamily: "Inter",
      color: color.text,
    },
    [
      h("div", { display: "flex", flexShrink: 0, alignItems: "center", gap: 10, marginLeft: -10 }, [
        h("img", { width: 72, height: 72 }, undefined, { src: logo, width: 72, height: 72 }),
        h("div", { fontSize: 34, fontWeight: 600, letterSpacing: "-0.02em" }, "semola"),
      ]),
      h("div", { display: "flex", flexDirection: "column", justifyContent: "center", gap: 20, flexGrow: 1, paddingBottom: 90 }, [
        h(
          "div",
          { fontSize: titleSize(title), fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1.06, maxWidth: 1000 },
          title,
        ),
        description
          ? h("div", { fontSize: 26, color: color.text2, lineHeight: 1.4, maxWidth: 960 }, shorten(description))
          : h("div", {}, ""),
      ]),
      h("div", { display: "flex", position: "absolute", left: 80, right: 80, bottom: 56, justifyContent: "space-between", alignItems: "center", borderTop: `1px solid ${color.line}`, paddingTop: 28 }, [
        h("div", { fontFamily: "JetBrains Mono", fontSize: 24, color: color.accent }, label),
        h("div", { fontFamily: "JetBrains Mono", fontSize: 24, color: color.text3 }, "npm install semola"),
      ]),
    ],
  );

export const renderOgImages = async () => {
  const out = join(dist, "og");
  mkdirSync(out, { recursive: true });
  let count = 0;
  for (const file of walk(dist)) {
    const html = readFileSync(file, "utf8");
    const image = meta(html, "og:image");
    if (!image) throw new Error(`og: ${relative(dist, file)} has no og:image`);
    const slug = image.match(/\/og\/(.+)\.png$/)?.[1];
    if (!slug) throw new Error(`og: unexpected og:image ${image}`);
    const title = (meta(html, "og:title") ?? "Semola").replace(/ · Semola$/, "");
    const description = meta(html, "og:description") ?? "";
    const path = `/${relative(dist, file).replace(/\\/g, "/").replace(/\.html$/, "").replace(/^index$/, "")}`;
    const svg = await satori(card(title, description, labelOf(path)) as never, { width: 1200, height: 630, fonts });
    const png = new Resvg(svg, { fitTo: { mode: "width", value: 1200 } }).render().asPng();
    writeFileSync(join(out, `${slug}.png`), png);
    count++;
  }
  return count;
};

if (import.meta.main) {
  console.log(`og: ${await renderOgImages()} images`);
}
