const sessions = new Map([["token_ada", "u_1"]]);
const verifyToken = async (token: string) => sessions.get(token);

// #region middleware
import { Api, Middleware } from "semola/api";
import { object, string } from "semola/schema";

const auth = new Middleware({
  // Declared, so validation and the OpenAPI document know about the 401.
  response: { 401: object({ error: string() }) },
  handler: async (c) => {
    const header = c.raw.headers.get("authorization") ?? "";
    const userId = await verifyToken(header.replace(/^Bearer /, ""));

    if (!userId) {
      return c.json(401, { error: "Invalid token" });
    }

    return { userId };
  },
});

export const api = new Api();

api.defineRoute({
  path: "/me",
  method: "GET",
  middlewares: [auth] as const,
  response: { 200: object({ userId: string() }) },
  handler: (c) => c.json(200, { userId: c.get("userId") }),
});
// #endregion
