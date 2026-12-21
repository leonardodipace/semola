import sitemap from "@astrojs/sitemap";
import { defineConfig, fontProviders } from "astro/config";
import { copyButton } from "./src/lib/copy-transformer.ts";
import { cssVariablesTheme } from "./src/lib/highlight.ts";

const localFont = (name, cssVariable, file, weight, display, fallback) => ({
  provider: fontProviders.local(),
  name,
  cssVariable,
  display,
  fallbacks: [fallback],
  options: { variants: [{ src: [`./src/fonts/${file}`], weight, style: "normal" }] },
});

export default defineConfig({
  site: "https://semo.la",
  trailingSlash: "never",
  build: {
    format: "file",
    inlineStylesheets: "always",
  },
  compressHTML: true,
  prefetch: false,
  fonts: [
    localFont("Inter", "--font-sans", "inter.woff2", "100 900", "swap", "sans-serif"),
    // Code keeps whichever face it first rendered in, so a late font never reflows a sample.
    localFont("JetBrains Mono", "--font-mono", "jetbrains-mono.woff2", "100 800", "optional", "monospace"),
  ],
  security: {
    // A <meta> policy on each page that allows its own inline scripts by hash. frame-ancestors
    // only works as a header, so it is in public/_headers.
    csp: {
      directives: ["default-src 'self'", "img-src 'self' data:", "base-uri 'self'", "form-action 'none'"],
      // Pagefind's search index is WebAssembly.
      scriptDirective: { resources: ["'self'", "'wasm-unsafe-eval'"] },
      // Highlighted code and the demos set inline style attributes, which hashes cannot allow.
      styleDirective: { resources: ["'self'", "'unsafe-inline'"] },
    },
  },
  markdown: {
    shikiConfig: {
      theme: cssVariablesTheme,
      transformers: [copyButton],
    },
  },
  integrations: [sitemap()],
});
