// #region api
import { Api } from "semola/api";
import { object, string } from "semola/schema";

export const api = new Api({
  openapi: { title: "Hello API", version: "1.0.0" },
});

export const hello = api.defineRoute({
  path: "/hello/:name",
  method: "GET",
  request: { params: object({ name: string().min(1) }) },
  response: { 200: object({ message: string() }) },
  handler: (c) => c.json(200, { message: `Hello, ${c.req.params.name}` }),
});

api.defineRoute({
  path: "/openapi.json",
  method: "GET",
  handler: () => api.getOpenApiSpec(),
});
// #endregion
