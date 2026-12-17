import sitemap from "@astrojs/sitemap";
import { defineConfig } from "astro/config";
import { copyButton } from "./src/lib/copy-transformer.ts";
import { cssVariablesTheme } from "./src/lib/highlight.ts";

export default defineConfig({
  site: "https://semo.la",
  trailingSlash: "never",
  build: {
    format: "file",
    inlineStylesheets: "always",
  },
  compressHTML: true,
  prefetch: false,
  markdown: {
    shikiConfig: {
      theme: cssVariablesTheme,
      transformers: [copyButton],
    },
  },
  integrations: [
    sitemap({
      filter: (page) => !page.includes("/styleguide"),
    }),
  ],
});
