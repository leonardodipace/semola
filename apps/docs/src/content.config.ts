import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

// The reference lives with the library in /docs and is rendered here as-is.
// docs/getting-started.md is a short note for readers of the repository: the site's
// /docs/getting-started is its own page, built from the tested samples in examples/start.
const docs = defineCollection({
  loader: glob({ pattern: ["*.md", "!getting-started.md"], base: "../../docs" }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
  }),
});

export const collections = { docs };
