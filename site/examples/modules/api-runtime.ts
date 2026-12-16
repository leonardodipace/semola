import { Api } from "semola/api";
import { object, string } from "semola/schema";

// #region runtime
export const api = new Api({
  // Without a catch-all, Bun answers an uncaught error with its
  // development page (message and stack) unless NODE_ENV=production.
  onError: {
    response: { 500: object({ message: string() }) },
    handler: (c, error) => {
      console.error(error);
      return c.json(500, { message: "Internal server error" });
    },
  },
});

// Bun and Deno (`deno serve`) start a server for a module
// whose default export has a fetch method. Api has one.
export default api;

// Anything that takes a web-standard handler works too:
export const handle = (request: Request) => api.fetch(request);
// #endregion

api.defineRoute({
  path: "/boom",
  method: "GET",
  handler: () => {
    throw new Error("db password at /srv/app/secret.ts");
  },
});
