import { redis } from "./redis-client.js";

// #region cache
import { Cache } from "semola/cache";

type Session = { userId: string; role: "admin" | "member" };

const HOUR = 3_600_000;

export const sessions = new Cache<Session>({
  redis,
  prefix: "session",
  // Admins sign in again after an hour, everyone else after a day.
  ttl: (_key, session) => {
    if (session.role === "admin") return HOUR;

    return 24 * HOUR;
  },
  // SESSIONS_CACHE=off turns it off: set and delete do nothing, get is always a miss.
  enabled: process.env.SESSIONS_CACHE !== "off",
});

await sessions.set("s_admin", { userId: "u_1", role: "admin" });
await sessions.set("s_member", { userId: "u_2", role: "member" });
// #endregion
