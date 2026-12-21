import { Api } from "semola/api";
import { object, string } from "semola/schema";

export const api = new Api();

api.defineRoute({
  path: "/projects",
  method: "POST",
  request: { body: object({ name: string().min(1) }) },
  response: { 201: object({ id: string(), name: string() }) },
  handler: (c) => c.json(201, { id: "p_1", name: c.req.body.name }),
});
