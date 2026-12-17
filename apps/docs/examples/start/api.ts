// #region api
import { Api, ApiClient } from "semola/api";
import { object, string } from "semola/schema";

const api = new Api();

const hello = api.defineRoute({
  path: "/hello/:name",
  method: "GET",
  request: { params: object({ name: string().min(1) }) },
  response: { 200: object({ message: string() }) },
  handler: (c) => c.json(200, { message: `Hello, ${c.req.params.name}` }),
});

const server = await api.serve(Number(process.env.PORT ?? 3000));

// The client takes its types from the route. There is no code generator.
const client = ApiClient({ router: { hello }, baseUrl: server.url.origin });
const { message } = await client.hello({ params: { name: "Ada" } });

console.log(message);
// #endregion

export { server };
