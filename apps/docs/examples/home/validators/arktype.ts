import { type } from "arktype";
import { Api } from "semola/api";

export const api = new Api();

api.defineRoute({
  path: "/projects",
  method: "POST",
  request: { body: type({ name: "string > 0" }) },
  response: { 201: type({ id: "string", name: "string" }) },
  handler: (c) => c.json(201, { id: "p_1", name: c.req.body.name }),
});
