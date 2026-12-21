import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { HERO_TEST_OUTPUT } from "../../src/lib/output.js";
import { api } from "./api.js";
import shown from "./openapi.json" with { type: "json" };

test("the OpenAPI document matches the one the site shows", () => {
  expect(api.getOpenApiSpec()).toMatchObject(shown);
});

test("the test run the site shows matches api.test.ts", () => {
  const source = readFileSync(new URL("./api.test.ts", import.meta.url), "utf8");
  const names = [...source.matchAll(/^test\("([^"]+)"/gm)].map((match) => match[1]);
  const expectCalls = source.match(/\bexpect\(/g)?.length;

  const shownNames = [...HERO_TEST_OUTPUT.matchAll(/^\(pass\) (.+) \[[\d.]+ms\]$/gm)].map((match) => match[1]);

  expect(shownNames).toEqual(names);
  expect(HERO_TEST_OUTPUT).toContain(`\n ${names.length} pass\n`);
  expect(HERO_TEST_OUTPUT).toContain(`\n ${expectCalls} expect() calls\n`);
  expect(HERO_TEST_OUTPUT).toContain(`Ran ${names.length} tests across 1 file.`);
});
