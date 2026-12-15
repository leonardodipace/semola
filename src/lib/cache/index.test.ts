import { describe, expect, test } from "bun:test";
import { Cache } from "./index.js";

class MockRedisClient {
  private store = new Map<string, string>();
  private shouldFail = false;
  private lastSetOptions: { mode?: string; ttl?: number } | null = null;

  public setShouldFail(value: boolean) {
    this.shouldFail = value;
  }

  public async get(key: string) {
    if (this.shouldFail) {
      throw new Error("Redis connection error");
    }

    return this.store.get(key);
  }

  public async set(key: string, value: string, mode?: string, ttl?: number) {
    if (this.shouldFail) {
      throw new Error("Redis connection error");
    }

    this.lastSetOptions = { mode, ttl };

    this.store.set(key, value);

    return "OK";
  }

  public async del(key: string) {
    if (this.shouldFail) {
      throw new Error("Redis connection error");
    }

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

  public getStore() {
    return this.store;
  }

  public getLastSetOptions() {
    return this.lastSetOptions;
  }
}

const createMockRedis = () => {
  return new MockRedisClient();
};

describe("Cache", () => {
  test("should set, get and delete a value", async () => {
    const redis = createMockRedis();
    const cache = new Cache<{ id: number; name: string }>({ redis });

    const setValue = await cache.set("user:123", { id: 123, name: "Alice" });
    expect(setValue).toEqual({ id: 123, name: "Alice" });
    expect(redis.getStore().get("user:123")).toBe(
      JSON.stringify({ id: 123, name: "Alice" }),
    );
    expect(redis.getLastSetOptions()).toEqual({
      mode: undefined,
      ttl: undefined,
    });

    expect(await cache.get("user:123")).toEqual({ id: 123, name: "Alice" });
    expect(await cache.delete("user:123")).toBe(1);

    await expect(cache.get("user:123")).rejects.toMatchObject({
      name: "NotFoundError",
      message: "Key user:123 not found",
    });
  });

  test("should return 0 when deleting a non-existent key", async () => {
    const cache = new Cache<string>({ redis: createMockRedis() });

    expect(await cache.delete("nonexistent")).toBe(0);
  });

  test("should wrap Redis failures in CacheError", async () => {
    const redis = createMockRedis();
    const cache = new Cache<string>({ redis });

    redis.setShouldFail(true);

    await expect(cache.get("key")).rejects.toMatchObject({
      name: "CacheError",
      message: "Unable to get value for key key",
    });
    await expect(cache.set("key", "value")).rejects.toMatchObject({
      name: "CacheError",
      message: "Unable to set value for key key",
    });
    await expect(cache.delete("key")).rejects.toMatchObject({
      name: "CacheError",
      message: "Unable to delete key key",
    });
  });

  test("should throw DeserializationError on invalid JSON", async () => {
    const redis = createMockRedis();
    const cache = new Cache<object>({ redis });

    await redis.set("invalid", "not valid json {");

    await expect(cache.get("invalid")).rejects.toMatchObject({
      name: "DeserializationError",
      message: "Unable to deserialize value for key invalid",
    });
  });

  test("should throw SerializationError on stringify failure", async () => {
    const redis = createMockRedis();
    type CircularType = { a: number; self?: CircularType };
    const cache = new Cache<CircularType>({ redis });

    const circular: CircularType = { a: 1 };
    circular.self = circular;

    await expect(cache.set("circular", circular)).rejects.toMatchObject({
      name: "SerializationError",
      message: "Unable to serialize value for key circular",
    });
  });

  test("should bypass Redis when disabled", async () => {
    const redis = createMockRedis();
    await redis.set("key", JSON.stringify("value"));
    const cache = new Cache<string>({ redis, enabled: false });

    await expect(cache.get("key")).rejects.toMatchObject({
      name: "NotFoundError",
      message: "Key key not found",
    });
    expect(await cache.set("other", "value")).toBe("value");
    expect(redis.getStore().has("other")).toBe(false);
    expect(await cache.delete("key")).toBe(0);
    expect(redis.getStore().has("key")).toBe(true);
  });

  test("should prefix keys for get, set and delete", async () => {
    const redis = createMockRedis();
    const cache = new Cache<string>({ redis, prefix: "users" });

    await cache.set("123", "John");

    expect(redis.getStore().has("users:123")).toBe(true);
    expect(redis.getStore().has("123")).toBe(false);
    expect(await cache.get("123")).toBe("John");
    expect(await cache.delete("123")).toBe(1);
    expect(redis.getStore().has("users:123")).toBe(false);
  });

  describe("serializer/deserializer", () => {
    test("should use custom serializer and deserializer", async () => {
      const redis = createMockRedis();
      const cache = new Cache<{ name: string }>({
        redis,
        serializer: (value) => `custom:${value.name}`,
        deserializer: (raw) => ({ name: raw.replace("custom:", "") }),
      });

      await cache.set("key", { name: "John" });

      expect(redis.getStore().get("key")).toBe("custom:John");
      expect(await cache.get("key")).toEqual({ name: "John" });
    });

    test("should store an empty string and not treat it as a cache miss", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({
        redis,
        serializer: () => "",
        deserializer: (raw) => raw,
      });

      await cache.set("key", "value");

      expect(redis.getStore().get("key")).toBe("");
      expect(await cache.get("key")).toBe("");
    });
  });

  describe("ttl", () => {
    test("should store value with TTL when provided", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({ redis, ttl: 5000 });

      await cache.set("key", "value");

      expect(redis.getLastSetOptions()).toEqual({ mode: "PX", ttl: 5000 });
    });

    test("should store value with TTL equal to 0", async () => {
      const redis = createMockRedis();
      const cache = new Cache<string>({ redis, ttl: 0 });

      await cache.set("key", "value");

      expect(redis.getLastSetOptions()).toEqual({ mode: "PX", ttl: 0 });
    });

    test("should throw InvalidTTLError on negative, non integer and non finite TTL", async () => {
      for (const ttl of [-1, 0.1 + 0.2, NaN, Infinity]) {
        const cache = new Cache<string>({ redis: createMockRedis(), ttl });

        await expect(cache.set("key", "value")).rejects.toMatchObject({
          name: "InvalidTTLError",
          message: `Unable to save records with ttl equal to ${ttl}`,
        });
      }
    });

    test("should pass key and value to a TTL function and use its result", async () => {
      const redis = createMockRedis();
      let receivedKey: string | undefined;
      let receivedValue: string | undefined;

      const cache = new Cache<string>({
        redis,
        ttl: (key, value) => {
          receivedKey = key;
          receivedValue = value;
          return 1000;
        },
      });

      await cache.set("myKey", "myValue");

      expect(receivedKey).toBe("myKey");
      expect(receivedValue).toBe("myValue");
      expect(redis.getLastSetOptions()).toEqual({ mode: "PX", ttl: 1000 });
    });

    test("should throw InvalidTTLError when the TTL function throws", async () => {
      const cache = new Cache<string>({
        redis: createMockRedis(),
        ttl: () => {
          throw new Error("ttl failed");
        },
      });

      await expect(cache.set("key", "value")).rejects.toMatchObject({
        name: "InvalidTTLError",
        message: "Unable to resolve ttl for key key",
      });
    });
  });
});
