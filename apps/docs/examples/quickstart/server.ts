// #region server
import { api } from "./api.js";

const server = await api.serve(Number(process.env.PORT ?? 3000));

console.log(`Listening on ${server.url}`);
// #endregion
