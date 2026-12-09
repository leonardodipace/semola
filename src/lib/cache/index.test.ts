import { describe, expect, test } from "bun:test";
import { Cache } from "./index.js";

// Mock Redis client for testing
class MockRedisClient {
  private store = new Map<string, string>();
  private lastSetOptions: { mode?: string; ttl?: number } | null = null;

  public async get(key: string) {
    return this.store.get(key);
  }

  public async set(key: string, value: string, mode?: string, ttl?: number) {
    this.lastSetOptions = { mode, ttl };

    this.store.set(key, value);

    return "OK";
  }

  public async del(key: string) {
    const existed = this.store.has(key);

    if (!existed) {
      return 0;
    }

    this.store.delete(key);

    return 1;
  }

  public async send(command: string, args: string[]) {
    const [key = "", value = "", mode, ttl] = args;

    if (command === "GET") return this.get(key);
    if (command === "DEL") return this.del(key);
    if (command !== "SET") throw new Error(`Unsupported command: ${command}`);

    if (ttl === undefined) return this.set(key, value, mode);

    return this.set(key, value, mode, Number(ttl));
  }

  public clear() {
    this.store.clear();
  }

  public getStore() {
    return this.store;
  }

  public getLastSetOptions() {
    return this.lastSetOptions;
  }
}

// Helper to create a properly typed mock redis client for testing
const createMockRedis = () => {
  return new MockRedisClient();
};

describe("Cache", () => {
  describe("get", () => {
    test("should retrieve and parse a cached value", async () => {
      const redis = createMockRedis();
      const cache = new Cache<{ name: string }>({ redis });

      await redis.set("user:1", JSON.stringify({ name: "John" }));

      const data = await cache.get("user:1");
      expect(data).toEqual({ name: "John" });
    });

    test("should throw NotFoundError when key does not exist", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({ redis });

      const promise = cache.get("nonexistent");
      await expect(promise).rejects.toMatchObject({
        name: "NotFoundError",
        message: "Key nonexistent not found",
      });
    });

    test("should throw DeserializationError on invalid JSON", async () => {
      const redis = createMockRedis();
      const cache = new Cache<object>({ redis });

      await redis.set("invalid", "not valid json {");

      const promise = cache.get("invalid");
      await expect(promise).rejects.toMatchObject({
        name: "DeserializationError",
        message: "Unable to deserialize value for key invalid",
      });
    });
  });

  describe("set", () => {
    test("should store a value in cache", async () => {
      const redis = createMockRedis();
      const cache = new Cache<{ name: string }>({ redis });

      const data = await cache.set("user:1", { name: "John" });
      expect(data).toEqual({ name: "John" });

      const stored = redis.getStore().get("user:1");
      expect(stored).toBe(JSON.stringify({ name: "John" }));
    });

    test("should store value with TTL when provided", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({ redis, ttl: 5000 });

      const data = await cache.set("key", "value");
      expect(data).toBe("value");
      expect(redis.getLastSetOptions()).toEqual({ mode: "PX", ttl: 5000 });
    });

    test("should throw SerializationError on stringify failure", async () => {
      const redis = createMockRedis();
      type CircularType = { a: number; self?: CircularType };
      const cache = new Cache<CircularType>({ redis });

      // Create circular reference that cannot be stringified
      const circular: CircularType = { a: 1 };
      circular.self = circular;

      const promise = cache.set("circular", circular);
      await expect(promise).rejects.toMatchObject({
        name: "SerializationError",
        message: "Unable to serialize value for key circular",
      });
    });
  });

  describe("delete", () => {
    test("should delete an existing key", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({ redis });

      await redis.set("key", "value");
      expect(redis.getStore().has("key")).toBe(true);

      const count = await cache.delete("key");
      expect(count).toBe(1);
      expect(redis.getStore().has("key")).toBe(false);
    });
  });

  describe("enabled", () => {
    test("set should return value without storing when disabled", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({ redis, enabled: false });

      const data = await cache.set("key", "value");
      expect(data).toBe("value");
      expect(redis.getStore().has("key")).toBe(false);
    });
  });

  describe("prefix", () => {
    test("set should store with prefixed key in Redis", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({ redis, prefix: "users" });

      await cache.set("123", "John");
      expect(redis.getStore().has("users:123")).toBe(true);
      expect(redis.getStore().has("123")).toBe(false);
    });
  });

  describe("serializer/deserializer", () => {
    test("should not treat empty string value as cache miss", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({
        redis,
        serializer: () => "",
        deserializer: (raw) => raw,
      });

      await cache.set("key", "value");

      const data = await cache.get("key");
      expect(data).toBe("");
    });
  });
});
