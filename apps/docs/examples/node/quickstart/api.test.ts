// #region test
import assert from "node:assert/strict";
import { test } from "node:test";
import { api } from "./api.ts";

test("GET /hello/:name greets by name", async () => {
  const res = await api.fetch(new Request("http://localhost/hello/Ada"));

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { message: "Hello, Ada" });
});
// #endregion
