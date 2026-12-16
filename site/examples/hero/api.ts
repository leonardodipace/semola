// #region route
import { Api } from "semola/api";
import { email, object, string } from "semola/schema";
import { db } from "./db.js";

export const api = new Api({
  openapi: { title: "Accounts", version: "1.0.0" },
});

const User = object({ id: string(), email: email() });

export const getUser = api.defineRoute({
  path: "/users/:id",
  method: "GET",
  request: { params: object({ id: string() }) },
  response: { 200: User, 404: object({ message: string() }) },
  handler: async (c) => {
    const { id } = c.req.params;
    const row = await db.users.findFirst({ where: { id } });

    if (!row) {
      return c.json(404, { message: "No such user" });
    }

    return c.json(200, { id: row.id, email: row.email });
  },
});
// #endregion

export const createUser = api.defineRoute({
  path: "/users",
  method: "POST",
  request: { body: object({ email: email(), password: string().min(12) }) },
  response: { 201: User, 409: object({ message: string() }) },
  handler: async (c) => {
    const { email, password } = c.req.body;
    const taken = await db.users.findFirst({ where: { email } });

    if (taken) {
      return c.json(409, { message: "Email already registered" });
    }

    const row = await db.users.create({
      data: { email, passwordHash: await Bun.password.hash(password) },
    });

    return c.json(201, { id: row.id, email: row.email });
  },
});
