// #region redis
import { Cache } from "semola/cache";
import type { RedisClient } from "semola/redis";

const url = process.env.REDIS_URL ?? "redis://localhost:6379";
const base = new Bun.RedisClient(url);

// Any object with send() is a client: this one counts commands for a metrics panel.
export const commands = new Map<string, number>();

const redis: RedisClient = {
  send: (command, args) => {
    commands.set(command, (commands.get(command) ?? 0) + 1);
    return base.send(command, args);
  },
};

export const flags = new Cache<boolean>({ redis, prefix: "flag" });

await flags.set("new-checkout", true);
await flags.get("new-checkout");
// commands: Map { "SET" => 1, "GET" => 1 }
// #endregion
export { base };
