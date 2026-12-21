import { createHash } from "node:crypto";
import { createTransformerFactory, rendererRich } from "@shikijs/twoslash/core";
import type { Element, ElementContent, Root } from "hast";
import { createCssVariablesTheme, createHighlighter, type DecorationItem, type ShikiTransformer } from "shiki";
import { sampleSource } from "./samples";

export const cssVariablesTheme = createCssVariablesTheme({
  name: "semola",
  variablePrefix: "--shiki-",
  fontStyle: true,
});

let highlighter: ReturnType<typeof createHighlighter> | undefined;

const getHighlighter = () => {
  highlighter ??= createHighlighter({
    themes: [cssVariablesTheme],
    langs: ["typescript", "json", "shellscript", "sql", "text"],
  });

  return highlighter;
};

// Runtime typings (process.env) carry pages of Markdown that a popup has no room for.
const firstParagraph = (docs: string) => {
  const [paragraph = ""] = docs.split(/\n\s*\n/);

  return paragraph
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`/g, "")
    .trim();
};

const hovers = createTransformerFactory(
  () => {
    throw new Error("twoslash: no precomputed result");
  },
  rendererRich({
    jsdoc: true,
    processHoverDocs: firstParagraph,
    hast: {
      hoverToken: { class: "ts-hover", properties: { tabindex: "-1" } },
      hoverPopup: { class: "ts-popup-source" },
      popupDocs: { tagName: "span" },
      popupDocsTags: { tagName: "span" },
      hoverCompose: ({ popup, token }) => [token, popup],
    },
  }),
);

const hasClass = (node: ElementContent, name: string) => {
  if (node.type !== "element") return false;

  const value = node.properties.className ?? node.properties.class;
  if (Array.isArray(value)) return value.map(String).includes(name);

  return String(value ?? "")
    .split(" ")
    .includes(name);
};

// One-letter classes (styled in code.css): a long type is hundreds of spans, and an inline style is most of each.
const TOKEN_CLASS: Record<string, string> = {
  keyword: "k",
  string: "s",
  "string-expression": "s",
  link: "s",
  function: "f",
  constant: "c",
  parameter: "p",
  comment: "m",
  punctuation: "u",
};

const TOKEN_STYLE = /^color:var\(--shiki-token-(?<token>[\w-]+)\)$/;

// A class name, "" for plain text in the default color, or null to keep the node as it is.
const tokenClass = (node: Element) => {
  if (node.tagName !== "span") return null;

  const properties = Object.keys(node.properties);
  const [onlyProperty] = properties;
  if (properties.length !== 1) return null;
  if (onlyProperty !== "style") return null;

  const style = String(node.properties.style ?? "");
  const token = style.match(TOKEN_STYLE)?.groups?.token;
  if (token) return TOKEN_CLASS[token] ?? null;
  if (style === "") return "";
  if (style === "color:var(--shiki-foreground)") return "";

  return null;
};

const textOf = (node: Element) => {
  let text = "";

  for (const child of node.children) {
    if (child.type !== "text") return null;
    text += child.value;
  }

  return text;
};

// Spans `compact` created, with their class, so a run of tokens merges into one.
const tokenSpans = new WeakMap<Element, string>();

const appendText = (out: ElementContent[], value: string) => {
  const last = out.at(-1);
  if (last?.type === "text") {
    last.value += value;
    return;
  }

  out.push({ type: "text", value });
};

const appendToken = (out: ElementContent[], className: string, value: string) => {
  const last = out.at(-1);
  if (last?.type === "element") {
    const [text] = last.children;
    if (tokenSpans.get(last) === className) {
      if (text?.type === "text") {
        text.value += value;
        return;
      }
    }
  }

  const span: Element = { type: "element", tagName: "span", properties: { className: [className] }, children: [{ type: "text", value }] };
  tokenSpans.set(span, className);
  out.push(span);
};

// Twoslash wraps the type in <code><pre><code>, and a <pre> may not sit inside a <code>.
const unwrapPre = (nodes: ElementContent[]) =>
  nodes.flatMap((child) => {
    if (child.type !== "element") return [child];
    if (child.tagName !== "pre") return [child];

    return child.children.flatMap((inner) => {
      if (inner.type !== "element") return [inner];
      if (inner.tagName !== "code") return [inner];

      return inner.children;
    });
  });

// Popup content is display-only: no tab stops, no inline styles, same-colored tokens merged.
const compact = (nodes: ElementContent[]) => {
  const out: ElementContent[] = [];

  for (const node of nodes) {
    if (node.type !== "element") {
      out.push(node);
      continue;
    }

    // JSDoc tags (@param, @example) would make a popup a manual page.
    if (hasClass(node, "twoslash-popup-docs-tags")) continue;

    node.children = compact(node.children);

    if (node.tagName === "code") {
      if (hasClass(node, "twoslash-popup-code")) node.children = unwrapPre(node.children);
    }

    if (node.tagName === "pre") {
      delete node.properties.tabindex;
      delete node.properties.tabIndex;
      delete node.properties.style;
    }

    // The popup's <pre> keeps the newlines between lines, so their wrappers can go.
    if (node.tagName === "span") {
      if (hasClass(node, "line")) {
        out.push(...node.children);
        continue;
      }
    }

    const className = tokenClass(node);
    if (className === null) {
      out.push(node);
      continue;
    }

    const text = textOf(node);
    if (text === null) {
      out.push(node);
      continue;
    }

    if (className === "") {
      appendText(out, text);
      continue;
    }

    appendToken(out, className, text);
  }

  return out;
};

// Each distinct hover type goes into one <template>, so its nodes are neither in the page's DOM, read aloud nor copied.
const typesToTemplates: ShikiTransformer = {
  name: "semola:type-templates",
  root(root: Root) {
    const templates = new Map<string, Element>();

    const moveToTemplate = (hover: Element) => {
      const popup = hover.children.find((part) => hasClass(part, "ts-popup-source"));
      if (popup?.type !== "element") return;

      hover.children = hover.children.filter((part) => part !== popup);

      const content = compact(popup.children);
      const key = createHash("sha1").update(JSON.stringify(content)).digest("base64url").slice(0, 10);
      hover.properties["data-type"] = key;
      if (templates.has(key)) return;

      templates.set(key, {
        type: "element",
        tagName: "template",
        properties: { "data-type": key },
        children: [],
        content: { type: "root", children: content },
      } as Element);
    };

    const visit = (node: Element) => {
      for (const child of node.children) {
        if (child.type !== "element") continue;
        if (hasClass(child, "ts-hover")) moveToTemplate(child);

        visit(child);
      }
    };

    for (const child of root.children) {
      if (child.type === "element") visit(child);
    }

    root.children.push(...templates.values());
  },
};

type HighlightOptions = {
  decorations?: DecorationItem[];
  highlightLines?: number[];
};

const USES_SEMOLA = /from "(semola(\/[\w-]+)?|\.\.?\/[^"]+)"/;

// A TypeScript sample read with sample() that uses semola, directly or through a sibling file, gets type hovers.
const typeHovers = async (code: string, lang: string) => {
  if (lang !== "ts") return [];

  const source = sampleSource(code);
  if (!source) return [];
  if (!USES_SEMOLA.test([...source.before, code].join("\n"))) return [];

  // Loaded on first use: astro.config.mjs imports this module for the theme.
  const { runTwoslash } = await import("./twoslash");
  const result = runTwoslash(source);

  return [hovers({ twoslasher: () => result, langs: ["ts"], throws: true }), typesToTemplates];
};

const SHIKI_LANGS: Record<string, string> = { ts: "typescript", sh: "shellscript" };

export const highlight = async (code: string, lang: string, options: HighlightOptions = {}) => {
  const shiki = await getHighlighter();
  const highlighted = new Set(options.highlightLines ?? []);
  const hoverTransformers = await typeHovers(code, lang);

  return shiki.codeToHtml(code, {
    lang: SHIKI_LANGS[lang] ?? lang,
    theme: "semola",
    decorations: options.decorations,
    transformers: [
      ...hoverTransformers,
      {
        line(node, line) {
          if (highlighted.has(line)) this.addClassToHast(node, "is-highlighted");
        },
        pre(node) {
          delete node.properties.style;
        },
      },
    ],
  });
};
