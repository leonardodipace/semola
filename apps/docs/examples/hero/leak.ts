import { Api } from "semola/api";
import { email, object, string } from "semola/schema";
import { db } from "./db.js";

const api = new Api();
const User = object({ id: string(), email: email() });

api.defineRoute({
  path: "/users/:id",
  method: "GET",
  request: { params: object({ id: string() }) },
  response: { 200: User, 404: object({ message: string() }) },
  handler: async (c) => {
    // #region leak
    const { id } = c.req.params;
    const row = await db.users.findFirst({ where: { id } });

    if (!row) {
      return c.json(404, { message: "No such user" });
    }

    // @ts-expect-error the row carries passwordHash, the 200 schema does not
    return c.json(200, row);
    // #endregion
  },
});
