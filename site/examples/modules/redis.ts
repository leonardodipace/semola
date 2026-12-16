// #region redis
import { Redis } from "ioredis";
import { Cache } from "semola/cache";
import { fromIoredis } from "semola/redis";

const url = process.env.REDIS_URL ?? "redis://localhost:6379";
const redis = fromIoredis(new Redis(url));

export const sessions = new Cache<{ userId: string }>({
  redis,
  ttl: 3_600_000,
});
// #endregion
export { redis };
