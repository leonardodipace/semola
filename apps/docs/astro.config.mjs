import starlight from "@astrojs/starlight";
import { defineConfig, fontProviders } from "astro/config";
import starlightDotMd from "starlight-dot-md";
import starlightLlmsTxt from "starlight-llms-txt";

export default defineConfig({
  site: "https://semo.la",
  compressHTML: true,
  build: { inlineStylesheets: "always" },
  trailingSlash: "never",
  fonts: [
    {
      provider: fontProviders.google(),
      name: "Inter",
      cssVariable: "--font-sans",
      weights: ["100 900"],
      styles: ["normal"],
      subsets: ["latin"],
      fallbacks: ["sans-serif"],
      options: { experimental: { variableAxis: { opsz: [[14, 32]] } } },
    },
    {
      provider: fontProviders.google(),
      name: "JetBrains Mono",
      cssVariable: "--font-mono",
      weights: ["100 800"],
      styles: ["normal"],
      subsets: ["latin"],
      fallbacks: ["monospace"],
    },
  ],
  vite: { build: { cssTarget: ["chrome125", "firefox128", "safari17.5"] } },
  integrations: [
    starlight({
      title: "Semola",
      description:
        "A TypeScript backend toolkit with zero runtime dependencies: typed routes with OpenAPI, Redis queues, durable workflows and a SQL ORM in one package.",
      logo: { src: "./src/assets/logo.png", alt: "" },
      favicon: "/favicon.ico",
      social: [
        { icon: "github", label: "GitHub", href: "https://github.com/leonardodipace/semola" },
        { icon: "npm", label: "npm", href: "https://www.npmjs.com/package/semola" },
      ],
      editLink: { baseUrl: "https://github.com/leonardodipace/semola/edit/main/apps/docs/" },
      head: [
        { tag: "meta", attrs: { property: "og:image", content: "https://semo.la/og.png" } },
        { tag: "link", attrs: { rel: "apple-touch-icon", href: "/apple-touch-icon.png" } },
      ],
      customCss: ["./src/styles/tokens.css", "./src/styles/global.css", "./src/styles/docs.css", "./src/styles/code.css"],
      components: {
        Head: "./src/components/Head.astro",
        Header: "./src/components/Header.astro",
        ContentPanel: "./src/components/ContentPanel.astro",
        MobileMenuFooter: "./src/components/MobileMenuFooter.astro",
        PageFrame: "./src/components/PageFrame.astro",
        PageTitle: "./src/components/PageTitle.astro",
      },
      disable404Route: true,
      pagefind: { index: { excludeSelectors: [".twoslash-popup-container"] } },
      plugins: [starlightLlmsTxt(), starlightDotMd()],
      sidebar: [
        { label: "Guide", items: ["docs", { label: "Get started", slug: "docs/getting-started" }] },
        { label: "HTTP & Jobs", items: ["docs/api", "docs/queue", "docs/pubsub", "docs/cron", "docs/workflow", "docs/redis"] },
        { label: "Data & Auth", items: ["docs/orm", "docs/cache", "docs/policy", "docs/i18n", "docs/schema"] },
        {
          label: "Utilities",
          items: ["docs/errors", "docs/logging", "docs/otel", "docs/prompts", "docs/cli", "docs/extra"],
        },
      ],
    }),
  ],
});
