// #region client
import { ApiClient } from "semola/api";
import { hello } from "./api.js";

const client = ApiClient({
  router: { hello },
  baseUrl: "http://localhost:3000",
});

const { message } = await client.hello({ params: { name: "Ada" } });

console.log(message);
// #endregion
