import { describe, expect, test } from "bun:test";
import { PubSub } from "./index.js";

type Handler = (message: string, channel: string) => void | Promise<void>;

class MockRedisClient {
  private subscriptions = new Map<string, Handler[]>();
  private subscribeCalls = new Map<string, number>();
  private unsubscribeCalls = new Map<string, number>();
  private shouldFail = false;
  private subscribeGate: Promise<void> | null = null;
  private releaseSubscribeGate: (() => void) | null = null;

  public setShouldFail(value: boolean) {
    this.shouldFail = value;
  }

  public blockNextSubscribe() {
    this.subscribeGate = new Promise((resolve) => {
      this.releaseSubscribeGate = resolve;
    });
  }

  public unblockNextSubscribe() {
    if (!this.releaseSubscribeGate) {
      return;
    }

    this.releaseSubscribeGate();
    this.releaseSubscribeGate = null;
  }

  public async publish(channel: string, message: string) {
    if (this.shouldFail) {
      throw new Error("Redis connection error");
    }

    let count = 0;

    // Trigger all channel subscriptions
    const channelHandlers = this.subscriptions.get(channel);

    if (channelHandlers) {
      for (const handler of channelHandlers) {
        await handler(message, channel);
        count++;
      }
    }

    return count;
  }

  public async subscribe(channel: string, handler: Handler) {
    if (this.subscribeGate) {
      await this.subscribeGate;
      this.subscribeGate = null;
    }

    if (this.shouldFail) {
      throw new Error("Redis connection error");
    }

    const subscribeCount = this.subscribeCalls.get(channel) ?? 0;

    this.subscribeCalls.set(channel, subscribeCount + 1);

    const handlers = this.subscriptions.get(channel) ?? [];
    handlers.push(handler);
    this.subscriptions.set(channel, handlers);

    return handlers.length;
  }

  public async unsubscribe(channel: string, handler?: Handler) {
    if (this.shouldFail) {
      throw new Error("Redis connection error");
    }

    const unsubscribeCount = this.unsubscribeCalls.get(channel) ?? 0;

    this.unsubscribeCalls.set(channel, unsubscribeCount + 1);

    if (!handler) {
      this.subscriptions.delete(channel);
      return;
    }

    const handlers = this.subscriptions.get(channel);

    if (!handlers) {
      return;
    }

    const remaining = handlers.filter((entry) => entry !== handler);

    if (remaining.length === 0) {
      this.subscriptions.delete(channel);
      return;
    }

    this.subscriptions.set(channel, remaining);
  }

  public async send(command: string, args: string[]) {
    if (command !== "PUBLISH") {
      throw new Error(`Unsupported command: ${command}`);
    }

    const [channel = "", message = ""] = args;

    return this.publish(channel, message);
  }

  public clear() {
    this.subscriptions.clear();
  }

  public getSubscriptions() {
    return this.subscriptions;
  }

  public getSubscribeCallCount(channel: string) {
    return this.subscribeCalls.get(channel) ?? 0;
  }

  public getUnsubscribeCallCount(channel: string) {
    return this.unsubscribeCalls.get(channel) ?? 0;
  }
}

const createMockRedis = () => {
  return new MockRedisClient();
};

describe("PubSub", () => {
  describe("Memory transport", () => {
    test("should publish and receive without redis clients", async () => {
      const pubsub = new PubSub<{ userId: string; action: string }>({
        transport: "memory",
        channel: "memory-user-events",
      });

      const messages: Array<{ userId: string; action: string }> = [];

      const unsubscribeHandler = await pubsub.subscribe(async (message) => {
        messages.push(message);
      });

      expect(typeof unsubscribeHandler).toBe("function");
      expect(pubsub.isActive()).toBe(true);

      const count = await pubsub.publish({
        userId: "123",
        action: "login",
      });

      expect(count).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(messages).toEqual([{ userId: "123", action: "login" }]);

      await unsubscribeHandler();

      expect(pubsub.isActive()).toBe(false);
    });
  });

  describe("Channel mode", () => {
    test("should buffer async iteration and unsubscribe when the loop exits", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      const iterator = pubsub[Symbol.asyncIterator]();
      const first = iterator.next();

      await pubsub.publish({ message: "one" });
      await pubsub.publish({ message: "two" });

      expect((await first).value).toEqual({ message: "one" });
      expect((await iterator.next()).value).toEqual({ message: "two" });

      await iterator.return?.();

      expect(redis.getUnsubscribeCallCount("test")).toBe(1);
      expect(pubsub.isActive()).toBe(false);
    });

    test("should end a pending async iteration when the signal aborts", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      const controller = new AbortController();
      const received: string[] = [];

      const consumed = (async () => {
        for await (const message of pubsub.listen({
          signal: controller.signal,
        })) {
          received.push(message.message);
        }
      })();

      await pubsub.publish({ message: "one" });

      controller.abort();

      await consumed;

      expect(received).toEqual(["one"]);
      expect(redis.getUnsubscribeCallCount("test")).toBe(1);
      expect(pubsub.isActive()).toBe(false);
    });

    test("should unsubscribe when return wins the subscribe race", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      redis.blockNextSubscribe();

      const iterator = pubsub.listen();
      const pending = iterator.next();

      await Promise.resolve();
      await Promise.resolve();

      const returned = iterator.return?.() ?? Promise.resolve();

      redis.unblockNextSubscribe();

      await returned;

      expect(await pending).toEqual({ value: undefined, done: true });

      expect(redis.getSubscribeCallCount("test")).toBe(1);
      expect(redis.getUnsubscribeCallCount("test")).toBe(1);
      expect(pubsub.isActive()).toBe(false);
    });

    test("should throw when unsubscribing without subscription", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      const promise = pubsub.unsubscribe();

      await expect(promise).rejects.toMatchObject({
        name: "UnsubscribeError",
        message: "Not subscribed",
      });
    });
  });

  describe("Error handling", () => {
    test("should handle publish errors", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      redis.setShouldFail(true);

      const promise = pubsub.publish({ message: "message" });

      await expect(promise).rejects.toMatchObject({
        name: "PublishError",
        message: "Unable to publish to test",
      });
    });

    test("should handle subscribe errors", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      redis.setShouldFail(true);

      const promise = pubsub.subscribe(async () => {});

      await expect(promise).rejects.toMatchObject({
        name: "SubscribeError",
        message: "Unable to subscribe to test",
      });

      expect(pubsub.isActive()).toBe(false);
    });

    test("should handle invalid JSON gracefully", async () => {
      const redis = createMockRedis();

      const pubsub = new PubSub<{ name: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      const messages: { name: string }[] = [];

      await pubsub.subscribe(async (message) => {
        messages.push(message);
      });

      // Simulate receiving invalid JSON
      const handlers = redis.getSubscriptions().get("test");
      const firstHandler = handlers?.[0];

      if (firstHandler) {
        await firstHandler("not valid json {", "test");
      }

      // Should not receive any messages due to parse error
      expect(messages).toHaveLength(0);

      // Subscription should still be active
      expect(pubsub.isActive()).toBe(true);
    });
  });

  describe("Lifecycle", () => {
    test("should unsubscribe Redis only when last handler is removed", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      const unsubscribeHandler1 = await pubsub.subscribe(async () => {});
      const unsubscribeHandler2 = await pubsub.subscribe(async () => {});

      expect(redis.getSubscribeCallCount("test")).toBe(1);
      expect(redis.getUnsubscribeCallCount("test")).toBe(0);

      await unsubscribeHandler1();

      expect(redis.getUnsubscribeCallCount("test")).toBe(0);
      expect(pubsub.isActive()).toBe(true);

      await unsubscribeHandler2();

      expect(redis.getUnsubscribeCallCount("test")).toBe(1);
      expect(pubsub.isActive()).toBe(false);
    });

    test("should prevent concurrent unsubscribe calls", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      await pubsub.subscribe(async () => {});

      expect(pubsub.isActive()).toBe(true);

      // Attempt two concurrent unsubscribe calls
      const results = await Promise.allSettled([
        pubsub.unsubscribe(),
        pubsub.unsubscribe(),
      ]);

      // Only one should succeed, the other should throw
      const successCount = results.filter(
        (r) => r.status === "fulfilled",
      ).length;
      const failureCount = results.filter(
        (r) => r.status === "rejected",
      ).length;

      expect(successCount).toBe(1);
      expect(failureCount).toBe(1);
      expect(pubsub.isActive()).toBe(false);
    });

    test("should remove new handler when in-flight subscribe fails", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      redis.blockNextSubscribe();

      const subscribePromise = pubsub.subscribe(async () => {});

      await Promise.resolve();

      redis.setShouldFail(true);
      redis.unblockNextSubscribe();

      await expect(subscribePromise).rejects.toMatchObject({
        name: "SubscribeError",
        message: "Unable to subscribe to test",
      });

      expect(pubsub.isActive()).toBe(false);
      expect(redis.getSubscribeCallCount("test")).toBe(0);

      redis.setShouldFail(false);

      const count = await pubsub.publish({
        message: "should-not-deliver",
      });

      expect(count).toBe(0);
    });
  });
});
