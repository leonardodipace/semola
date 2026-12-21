import { Api } from "semola/api";
import { z } from "zod";

export const api = new Api();

api.defineRoute({
  path: "/projects",
  method: "POST",
  request: { body: z.object({ name: z.string().min(1) }) },
  response: { 201: z.object({ id: z.string(), name: z.string() }) },
  handler: (c) => c.json(201, { id: "p_1", name: c.req.body.name }),
});
