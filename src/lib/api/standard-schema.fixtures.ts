import { type } from "arktype";
import * as v from "valibot";
import { z } from "zod";

export const providers = ["zod", "valibot", "arktype"] as const;

export type Provider = (typeof providers)[number];

export const schemaFor = {
  userWithAge: (provider: Provider) => {
    if (provider === "zod") {
      return z.object({
        user: z.object({ email: z.email() }),
        age: z.number(),
      });
    }

    if (provider === "valibot") {
      return v.object({
        user: v.object({ email: v.pipe(v.string(), v.email()) }),
        age: v.number(),
      });
    }

    return type({
      user: { email: "string.email" },
      age: "number",
    });
  },

  queryFilterTags: (provider: Provider) => {
    if (provider === "zod") {
      return z.object({
        filter: z.string(),
        tags: z.array(z.string()),
      });
    }

    if (provider === "valibot") {
      return v.object({
        filter: v.string(),
        tags: v.array(v.string()),
      });
    }

    return type({ filter: "string", tags: "string[]" });
  },
};

export const invalidUser = {
  user: { email: "bad" },
};
