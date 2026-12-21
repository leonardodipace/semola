import { expect, test } from "bun:test";
import { api } from "./api.js";
import shown from "./openapi.json" with { type: "json" };

test("the OpenAPI document matches the one the site shows", () => {
  expect(api.getOpenApiSpec()).toMatchObject(shown);
});
