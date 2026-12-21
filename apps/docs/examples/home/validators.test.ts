// The homepage's "Works with" tabs: the same route with each Standard Schema library.
import { describe, expect, test } from "bun:test";

const LIBRARIES = ["schema", "zod", "valibot", "arktype"] as const;

// Libraries that implement Standard JSON Schema, which OpenAPI output needs.
const WITH_JSON_SCHEMA = ["schema", "zod", "arktype"];

const post = (api: { fetch: (request: Request) => Promise<Response> }, body: unknown) =>
  api.fetch(new Request("http://test/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

describe.each(LIBRARIES)("%s", (library) => {
  test("validates the body and types the handler", async () => {
    const { api } = await import(`./validators/${library}.js`);

    const created = await post(api, { name: "site" });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ name: "site" });

    expect((await post(api, { name: "" })).status).toBe(400);
  });

  if (WITH_JSON_SCHEMA.includes(library)) {
    test("feeds the OpenAPI document", async () => {
      const { api } = await import(`./validators/${library}.js`);
      const body = api.getOpenApiSpec().paths["/projects"].post.requestBody.content["application/json"].schema;

      expect(body.properties.name).toMatchObject({ type: "string", minLength: 1 });
    });
  }
});
