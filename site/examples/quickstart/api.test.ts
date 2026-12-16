// #region test
import { expect, test } from "bun:test";
import { api } from "./api.js";

test("GET /hello/:name greets by name", async () => {
  const res = await api.fetch(new Request("http://localhost/hello/Ada"));

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ message: "Hello, Ada" });
});

test("the OpenAPI document lists the route", async () => {
  const res = await api.fetch(new Request("http://localhost/openapi.json"));
  const spec = await res.json();

  expect(Object.keys(spec.paths)).toContain("/hello/{name}");
});
// #endregion
