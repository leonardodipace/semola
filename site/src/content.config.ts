import { defineCollection, z } from "astro:content";
import { glob } from "astro/loaders";

// The reference lives with the library in /docs and is rendered here as-is.
const docs = defineCollection({
  loader: glob({ pattern: ["*.md", "!getting-started.md"], base: "../docs" }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
  }),
});

export const collections = { docs };
