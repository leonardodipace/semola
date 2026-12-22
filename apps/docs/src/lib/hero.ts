// The route on the home page and on /modules/api, and what it produces.
export const route = `import { Api } from "semola/api";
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
});`;

// POST /users, which the page does not show. The client calls it as `create`.
const CREATE_USER = `export const createUser = api.defineRoute({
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
});`;

// The client and the test import api.ts, which twoslash compiles without showing it.
const withApi = (file: string, code: string) => [`// @filename: api.ts`, route, CREATE_USER, `// @filename: ${file}`, code].join("\n");

export const client = withApi(
  "client.ts",
  `// ---cut---
import { ApiClient } from "semola/api";
import { createUser, getUser } from "./api.js";

export const client = ApiClient({
  router: { users: { get: getUser, create: createUser } },
  baseUrl: "https://accounts.internal",
});

export const lookup = async (id: string) => {
  const user = await client.users.get({ params: { id } });

  return user.email;
};`,
);

export const test = withApi(
  "api.test.ts",
  `import { expect, test } from "bun:test";
// ---cut---
import { api } from "./api.js";

test("GET /users/:id answers 404 for an unknown id", async () => {
  const res = await api.fetch(new Request("http://test/users/u_404"));

  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ message: "No such user" });
});`,
);

// What api.getOpenApiSpec() returns for the route.
export const openapi = JSON.stringify(
  {
    openapi: "3.1.0",
    info: { title: "Accounts", version: "1.0.0" },
    paths: {
      "/users/{id}": {
        get: {
          responses: {
            "200": {
              description: "Response with status 200",
              content: {
                "application/json": {
                  schema: { type: "object", properties: { id: { type: "string" }, email: { type: "string", format: "email" } }, required: ["id", "email"] },
                },
              },
            },
            "404": {
              description: "Response with status 404",
              content: { "application/json": { schema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] } } },
            },
          },
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        },
      },
    },
  },
  null,
  2,
);
