import { beforeAll, expect, test } from "bun:test";
import { applyMigrations } from "semola/orm";
import { db } from "./db.js";

beforeAll(async () => {
  await applyMigrations({ migrationsDir: `${import.meta.dir}/migrations`, db });
});

// #region test
import { api } from "./api.js";

test("GET /users/:id answers 404 for an unknown id", async () => {
  const res = await api.fetch(new Request("http://test/users/u_404"));

  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ message: "No such user" });
});
// #endregion

test("POST /users then GET /users/:id round-trips through the typed client", async () => {
  const { ApiClient } = await import("semola/api");
  const { createUser, getUser } = await import("./api.js");
  const client = ApiClient({
    router: { users: { get: getUser, create: createUser } },
    baseUrl: "http://test",
    fetch: (input, init) => api.fetch(new Request(input, init)),
  });

  const created = await client.users.create({ body: { email: "ada@example.com", password: "correct-horse-battery" } });
  const fetched = await client.users.get({ params: { id: created.id } });

  expect(fetched).toEqual({ id: created.id, email: "ada@example.com" });
});
