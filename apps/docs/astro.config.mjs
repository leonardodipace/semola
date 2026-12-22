import sitemap from "@astrojs/sitemap";
import { defineConfig, fontProviders } from "astro/config";
import { copyButton, cssVariablesTheme } from "./src/lib/shiki.ts";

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
    {
      provider: fontProviders.google(),
      name: "Inter",
      cssVariable: "--font-sans",
      weights: ["100 900"],
      styles: ["normal"],
      subsets: ["latin"],
      fallbacks: ["sans-serif"],
      // Optical sizing: headings use the tighter display cut.
      options: { experimental: { variableAxis: { opsz: [[14, 32]] } } },
    },
    // Code keeps whichever face it first rendered in, so a late font never reflows a sample.
    {
      provider: fontProviders.google(),
      name: "JetBrains Mono",
      cssVariable: "--font-mono",
      weights: ["100 800"],
      styles: ["normal"],
      subsets: ["latin"],
      display: "optional",
      fallbacks: ["monospace"],
    },
  ],
  security: {
    // frame-ancestors only works as a header, so it is in public/_headers.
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
