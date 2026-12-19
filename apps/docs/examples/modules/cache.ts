import { redis } from "./redis-client.js";

// #region cache
import { Cache } from "semola/cache";

type Profile = { name: string; plan: "free" | "pro" };

export const profiles = new Cache<Profile>({
  redis,
  prefix: "profile",
  ttl: 60_000,
});

await profiles.set("u_1", { name: "Ada", plan: "pro" });

const profile = await profiles.get("u_1");
// #endregion
export { profile };
