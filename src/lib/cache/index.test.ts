import { describe, expect, test } from "bun:test";
import { Cache } from "./index.js";

// Mock Redis client for testing
class MockRedisClient {
  private store = new Map<string, string>();
  private shouldFail = false;
  private lastSetOptions: { mode?: string; ttl?: number } | null = null;

  public setShouldFail(value: boolean) {
    this.shouldFail = value;
  }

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

    if (this.shouldFail) throw new Error("Redis connection error");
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

    test("should throw CacheError on Redis connection failure", async () => {
      const redis = createMockRedis();
      redis.setShouldFail(true);
      const cache = new Cache<string>({ redis });

      const promise = cache.get("key");
      await expect(promise).rejects.toMatchObject({
        name: "CacheError",
        message: "Unable to get value for key key",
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

    test("should store with the TTL a function returns for the key and value", async () => {
      const redis = createMockRedis();
      const cache = new Cache<{ priority: string }>({
        redis,
        ttl: (key, value) => {
          if (key !== "item") return 1;
          if (value.priority === "high") return 60000;

          return 5000;
        },
      });

      await cache.set("item", { priority: "high" });
      expect(redis.getLastSetOptions()).toEqual({ mode: "PX", ttl: 60000 });
    });

    test.each([
      ["a negative ttl", -1],
      ["a non-integer ttl", 0.1 + 0.2],
      ["a NaN ttl", Number.NaN],
      ["an infinite ttl", Number.POSITIVE_INFINITY],
    ])("should throw InvalidTTLError on %s", async (_label, ttl) => {
      const redis = createMockRedis();
      const fixed = new Cache<string>({ redis, ttl });
      const computed = new Cache<string>({ redis, ttl: () => ttl });

      for (const cache of [fixed, computed]) {
        await expect(cache.set("key", "value")).rejects.toMatchObject({
          name: "InvalidTTLError",
          message: `Unable to save records with ttl equal to ${ttl}`,
        });
      }

      expect(redis.getStore().size).toBe(0);
    });

    test("should throw InvalidTTLError when the ttl function throws", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({
        redis,
        ttl: () => {
          throw new Error("ttl failed");
        },
      });

      await expect(cache.set("key", "value")).rejects.toMatchObject({
        name: "InvalidTTLError",
        message: "Unable to resolve ttl for key key",
      });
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

    test("should throw CacheError on Redis connection failure", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({ redis });

      redis.setShouldFail(true);

      const promise = cache.set("key", "value");
      await expect(promise).rejects.toMatchObject({
        name: "CacheError",
        message: "Unable to set value for key key",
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

    test("should throw CacheError on Redis connection failure", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({ redis });

      redis.setShouldFail(true);

      const promise = cache.delete("key");
      await expect(promise).rejects.toMatchObject({
        name: "CacheError",
        message: "Unable to delete key key",
      });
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

    test("get should throw NotFoundError when disabled", async () => {
      const redis = createMockRedis();
      await redis.set("key", JSON.stringify("value"));
      const cache = new Cache<string>({ redis, enabled: false });

      const promise = cache.get("key");
      await expect(promise).rejects.toMatchObject({
        name: "NotFoundError",
        message: "Key key not found",
      });
    });

    test("delete should return 0 without deleting when disabled", async () => {
      const redis = createMockRedis();
      await redis.set("key", "value");
      const cache = new Cache<string>({ redis, enabled: false });

      const count = await cache.delete("key");
      expect(count).toBe(0);
      expect(redis.getStore().has("key")).toBe(true);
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

    test("get should use prefixed key in Redis", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({ redis, prefix: "users" });

      await redis.set("users:123", JSON.stringify("John"));

      const data = await cache.get("123");
      expect(data).toBe("John");
    });

    test("delete should delete with prefixed key in Redis", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({ redis, prefix: "users" });

      await redis.set("users:123", JSON.stringify("John"));

      const count = await cache.delete("123");
      expect(count).toBe(1);
      expect(redis.getStore().has("users:123")).toBe(false);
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

    test("should throw SerializationError when serializer throws", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({
        redis,
        serializer: () => {
          throw new Error("serializer failed");
        },
      });

      const promise = cache.set("key", "value");
      await expect(promise).rejects.toMatchObject({
        name: "SerializationError",
        message: "Unable to serialize value for key key",
      });
    });

    test("should throw DeserializationError when deserializer throws", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({
        redis,
        deserializer: () => {
          throw new Error("deserializer failed");
        },
      });

      await redis.set("key", "value");

      const promise = cache.get("key");
      await expect(promise).rejects.toMatchObject({
        name: "DeserializationError",
        message: "Unable to deserialize value for key key",
      });
    });
  });
});
