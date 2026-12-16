import { createHash } from "node:crypto";
import { createTransformerFactory, rendererRich } from "@shikijs/twoslash/core";
import type { Element, ElementContent, Root } from "hast";
import { createCssVariablesTheme, createHighlighter, type DecorationItem, type ShikiTransformer } from "shiki";
import type { TwoslashReturn } from "twoslash";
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

/* Type hovers -------------------------------------------------------------
   twoslash renders each hover's type next to its token. The transformer below
   moves every distinct type into a <template> after the block, keyed by a
   hash, and leaves `data-type="<hash>"` on the token. Template content is not
   part of the page's DOM, so a long sample does not add thousands of nodes,
   the types are not read aloud mid-code and copying code does not copy them.
   `src/scripts/twoslash.ts` shows a template next to its token. */

const hovers = createTransformerFactory(
  () => {
    throw new Error("twoslash: no precomputed result");
  },
  rendererRich({
    jsdoc: true,
    // The first paragraph of a doc comment, as plain text. Runtime typings
    // (process.env) carry pages of Markdown that a popup has no room for.
    processHoverDocs: (docs) =>
      docs
        .split(/\n\s*\n/)[0]!
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/`/g, "")
        .trim(),
    hast: {
      hoverToken: { class: "ts-hover", properties: { tabindex: "-1" } },
      hoverPopup: { class: "ts-popup-source" },
      popupDocs: { tagName: "span" },
      popupDocsTags: { tagName: "span" },
      hoverCompose: ({ popup, token }) => [token, popup],
    },
  }),
);

const isElement = (node: unknown): node is Element => (node as Element | undefined)?.type === "element";
const hasClass = (node: Element, name: string) => {
  const value = node.properties.className ?? node.properties.class;
  return (Array.isArray(value) ? value.map(String) : String(value ?? "").split(" ")).includes(name);
};

/* Token colors inside popups as one-letter classes (styled in code.css):
   a long type is hundreds of spans, and the inline style is most of each. */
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

const tokenClass = (node: Element) => {
  const style = String(node.properties.style ?? "");
  const match = style.match(/^color:var\(--shiki-token-([\w-]+)\)$/);
  if (match) return TOKEN_CLASS[match[1]!] ?? null;
  return style === "color:var(--shiki-foreground)" || style === "" ? "" : null;
};

/** Spans `compact` created, with their class, so a run of tokens merges into one. */
const tokenSpans = new WeakMap<Element, string>();

/**
 * Popup content is display-only: no tab stops or inline styles, and runs of
 * same-colored tokens merged into one span.
 */
const compact = (nodes: ElementContent[]): ElementContent[] => {
  const out: ElementContent[] = [];
  for (const node of nodes) {
    if (!isElement(node)) {
      out.push(node);
      continue;
    }
    // JSDoc tags (@param, @example) would make a popup a manual page.
    if (hasClass(node, "twoslash-popup-docs-tags")) continue;
    node.children = compact(node.children);
    // Twoslash wraps the type in <code><pre><code>…, and a <pre> may not sit inside a
    // <code>. Keep only the outer <code>; the popup CSS keeps the whitespace.
    if (node.tagName === "code" && hasClass(node, "twoslash-popup-code")) {
      node.children = node.children.flatMap((child) => {
        if (!isElement(child) || child.tagName !== "pre") return [child];
        return child.children.flatMap((inner) => (isElement(inner) && inner.tagName === "code" ? inner.children : [inner]));
      });
    }
    if (node.tagName === "pre") {
      delete node.properties.tabindex;
      delete node.properties.tabIndex;
      delete node.properties.style;
    }
    // Line wrappers go too: the popup's <pre> keeps the newlines between them.
    if (node.tagName === "span" && hasClass(node, "line")) {
      out.push(...node.children);
      continue;
    }
    const props = Object.keys(node.properties);
    const cls = node.tagName === "span" && props.length === 1 && props[0] === "style" ? tokenClass(node) : null;
    if (cls === null) {
      out.push(node);
      continue;
    }
    const text = node.children.map((child) => (child.type === "text" ? child.value : "")).join("");
    if (node.children.some((child) => child.type !== "text")) {
      out.push(node);
      continue;
    }
    const last = out.at(-1);
    if (cls === "") {
      if (last?.type === "text") last.value += text;
      else out.push({ type: "text", value: text });
    } else if (isElement(last) && tokenSpans.get(last) === cls && last.children[0]?.type === "text") {
      last.children[0].value += text;
    } else {
      const span: Element = { type: "element", tagName: "span", properties: { className: [cls] }, children: [{ type: "text", value: text }] };
      tokenSpans.set(span, cls);
      out.push(span);
    }
  }
  return out;
};

const typesToTemplates: ShikiTransformer = {
  name: "semola:type-templates",
  root(root: Root) {
    const templates = new Map<string, Element>();
    const visit = (node: Element) => {
      for (const child of node.children) {
        if (!isElement(child)) continue;
        if (hasClass(child, "ts-hover")) {
          const index = child.children.findIndex((part) => isElement(part) && hasClass(part, "ts-popup-source"));
          if (index !== -1) {
            const [popup] = child.children.splice(index, 1) as [Element];
            const content = compact(popup.children);
            const key = createHash("sha1").update(JSON.stringify(content)).digest("base64url").slice(0, 10);
            child.properties["data-type"] = key;
            if (!templates.has(key)) {
              templates.set(key, {
                type: "element",
                tagName: "template",
                properties: { "data-type": key },
                children: [],
                content: { type: "root", children: content },
              } as Element);
            }
          }
        }
        visit(child);
      }
    };
    for (const child of root.children) if (isElement(child)) visit(child);
    root.children.push(...templates.values());
  },
};

const twoslashTransformers = (result: TwoslashReturn): ShikiTransformer[] => [
  hovers({ twoslasher: () => result, langs: ["ts"], throws: true }),
  typesToTemplates,
];

type HighlightOptions = {
  decorations?: DecorationItem[];
  highlightLines?: number[];
  /**
   * Type hovers for samples read with `sample()` that use `semola`, directly
   * or through a sibling file (`./api.js`). `"auto"` (the default) falls back
   * to plain highlighting with a console warning if the sample does not
   * compile; `"strict"` throws instead.
   */
  twoslash?: "auto" | "strict" | false;
};

const USES_SEMOLA = /from "(semola(\/[\w-]+)?|\.\.?\/[^"]+)"/;

const compile = async (code: string, lang: string, options: HighlightOptions) => {
  const mode = options.twoslash ?? "auto";
  if (mode === false || lang !== "ts") return undefined;
  const source = sampleSource(code);
  if (!source || !USES_SEMOLA.test([...source.before, code].join("\n"))) {
    if (mode === "strict") throw new Error("highlight: strict type hovers need a sample() that imports semola");
    return undefined;
  }
  if (options.decorations?.length) {
    if (mode === "strict") throw new Error("highlight: type hovers cannot be combined with decorations");
    return undefined;
  }
  try {
    // Loaded on first use: astro.config.mjs imports this module for the theme.
    const { runTwoslash } = await import("./twoslash");
    return runTwoslash(source);
  } catch (error) {
    if (mode === "strict") throw error;
    console.warn(`[highlight] examples/${source.file}: no type hovers, plain highlighting instead.\n${String(error)}`);
    return undefined;
  }
};

export const highlight = async (code: string, lang: string, options: HighlightOptions = {}) => {
  const shiki = await getHighlighter();
  const highlighted = new Set(options.highlightLines ?? []);
  const twoslash = await compile(code, lang, options);

  return shiki.codeToHtml(code, {
    lang: lang === "ts" ? "typescript" : lang === "sh" ? "shellscript" : lang,
    theme: "semola",
    decorations: options.decorations,
    transformers: [
      ...(twoslash ? twoslashTransformers(twoslash) : []),
      {
        line(node, line) {
          if (highlighted.has(line)) {
            this.addClassToHast(node, "is-highlighted");
          }
        },
        pre(node) {
          delete node.properties.style;
        },
      },
    ],
  });
};
