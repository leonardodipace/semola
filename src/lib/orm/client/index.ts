import { OrmError } from "../errors.js";
import { fromBunSql, UNSUPPORTED_CLIENT_MESSAGE } from "./bun-sql.js";
import type { OrmClientInput } from "./types.js";

// Bun.SQL is a callable function; wrapped clients are plain objects.
const isClientLike = (client: unknown) => {
  if (typeof client === "function") return true;
  if (typeof client !== "object") return false;

  return client !== null;
};

export const toSqlClient = (client: OrmClientInput) => {
  if (!isClientLike(client)) {
    throw new OrmError(UNSUPPORTED_CLIENT_MESSAGE);
  }

  if ("adapter" in client) return client;

  return fromBunSql(client);
};

export { fromNodeSqlite } from "./node-sqlite.js";
export { fromPg } from "./pg.js";
export { fromPostgresJs } from "./postgres-js.js";
