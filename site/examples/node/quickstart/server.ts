// #region server
import { api } from "./api.ts";

const server = await api.serve(Number(process.env.PORT ?? 3000));

console.log(`Listening on ${server.url}`);
// #endregion
