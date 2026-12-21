import { Api } from "semola/api";
import * as v from "valibot";

export const api = new Api();

api.defineRoute({
  path: "/projects",
  method: "POST",
  request: { body: v.object({ name: v.pipe(v.string(), v.minLength(1)) }) },
  response: { 201: v.object({ id: v.string(), name: v.string() }) },
  handler: (c) => c.json(201, { id: "p_1", name: c.req.body.name }),
});
