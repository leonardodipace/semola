// #region api
import { Api } from "semola/api";
import { email, object, string } from "semola/schema";

export const api = new Api();

api.defineRoute({
  path: "/users/:id",
  method: "GET",
  request: {
    params: object({ id: string() }),
  },
  response: {
    200: object({ id: string(), email: email() }),
  },
  handler: async (c) => {
    return c.json(200, { id: c.req.params.id, email: "ada@example.com" });
  },
});
// #endregion
