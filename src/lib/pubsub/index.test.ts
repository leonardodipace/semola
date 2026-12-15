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
  private unsubscribeGate: Promise<void> | null = null;
  private releaseUnsubscribeGate: (() => void) | null = null;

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

  public blockNextUnsubscribe() {
    this.unsubscribeGate = new Promise((resolve) => {
      this.releaseUnsubscribeGate = resolve;
    });
  }

  public unblockNextUnsubscribe() {
    if (!this.releaseUnsubscribeGate) {
      return;
    }

    this.releaseUnsubscribeGate();
    this.releaseUnsubscribeGate = null;
  }

  public async publish(channel: string, message: string) {
    if (this.shouldFail) {
      throw new Error("Redis connection error");
    }

    let count = 0;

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
    if (this.unsubscribeGate) {
      await this.unsubscribeGate;
      this.unsubscribeGate = null;
    }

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
    test("should share a channel across instances without redis clients", async () => {
      const pubsub = new PubSub<{ userId: string; action: string }>({
        transport: "memory",
        channel: "memory-user-events",
      });
      const peer = new PubSub<{ userId: string; action: string }>({
        transport: "memory",
        channel: "memory-user-events",
      });
      const other = new PubSub<{ userId: string; action: string }>({
        transport: "memory",
        channel: "memory-other-events",
      });

      const messages: Array<{ userId: string; action: string }> = [];
      const otherMessages: unknown[] = [];

      await other.subscribe(async (message) => {
        otherMessages.push(message);
      });

      const unsubscribeHandler = await pubsub.subscribe(async (message) => {
        messages.push(message);
      });

      expect(pubsub.isActive()).toBe(true);

      const count = await pubsub.publish({
        userId: "123",
        action: "login",
      });

      expect(count).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(messages).toEqual([{ userId: "123", action: "login" }]);
      expect(otherMessages).toEqual([]);

      await peer.publish({ userId: "456", action: "logout" });
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(messages).toEqual([
        { userId: "123", action: "login" },
        { userId: "456", action: "logout" },
      ]);

      await unsubscribeHandler();
      await other.unsubscribe();

      expect(pubsub.isActive()).toBe(false);
    });
  });

  describe("Channel mode", () => {
    test("should publish and receive messages", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ userId: string; action: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "user-events",
      });

      const messages: Array<{ userId: string; action: string }> = [];
      const channels: string[] = [];

      await pubsub.subscribe(async (message, channel) => {
        messages.push(message);
        channels.push(channel);
      });

      expect(pubsub.isActive()).toBe(true);

      const count = await pubsub.publish({
        userId: "123",
        action: "login",
      });

      expect(count).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(messages).toEqual([{ userId: "123", action: "login" }]);
      expect(channels).toEqual(["user-events"]);
    });

    test("should fan out messages to multiple handlers on one instance", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      const handler1Messages: string[] = [];
      const handler2Messages: string[] = [];

      await pubsub.subscribe(async (message) => {
        handler1Messages.push(message.message);
      });

      await pubsub.subscribe(async (message) => {
        handler2Messages.push(message.message);
      });

      const publishCount = await pubsub.publish({
        message: "hello",
      });

      expect(publishCount).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(handler1Messages).toEqual(["hello"]);
      expect(handler2Messages).toEqual(["hello"]);
      expect(redis.getSubscribeCallCount("test")).toBe(1);
    });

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

    test("should end immediately when the signal is already aborted", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      const controller = new AbortController();

      controller.abort();

      const iterator = pubsub.listen({ signal: controller.signal });

      expect(await iterator.next()).toEqual({ value: undefined, done: true });
      expect(redis.getSubscribeCallCount("test")).toBe(0);
      expect(pubsub.isActive()).toBe(false);
    });

    test("should surface subscribe errors through async iteration", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      redis.setShouldFail(true);

      const iterator = pubsub.listen();

      await expect(iterator.next()).rejects.toMatchObject({
        name: "SubscribeError",
        message: "Unable to subscribe to test",
      });
    });

    test("should ignore abort after the iterator returns", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      const controller = new AbortController();
      const rejections: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        rejections.push(reason);
      };

      process.on("unhandledRejection", onUnhandled);

      const iterator = pubsub.listen({ signal: controller.signal });

      await pubsub.publish({ message: "one" });
      await iterator.next();
      await iterator.return?.();

      controller.abort();
      await new Promise((resolve) => setTimeout(resolve, 20));

      process.off("unhandledRejection", onUnhandled);

      expect(rejections).toEqual([]);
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
    test("should handle serialization errors", async () => {
      const redis = createMockRedis();

      type CircularType = { a: number; self?: CircularType };

      const pubsub = new PubSub<CircularType>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      const circular: CircularType = { a: 1 };

      circular.self = circular;

      const promise = pubsub.publish(circular);

      await expect(promise).rejects.toMatchObject({
        name: "SerializationError",
        message: "Unable to serialize message",
      });
    });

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

    test("should handle unsubscribe errors", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      await pubsub.subscribe(async () => {});

      redis.setShouldFail(true);

      const promise = pubsub.unsubscribe();

      await expect(promise).rejects.toMatchObject({
        name: "UnsubscribeError",
        message: "Unable to unsubscribe from test",
      });

      expect(pubsub.isActive()).toBe(true);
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

      const handlers = redis.getSubscriptions().get("test");
      const firstHandler = handlers?.[0];

      if (firstHandler) {
        await firstHandler("not valid json {", "test");
      }

      expect(messages).toHaveLength(0);

      expect(pubsub.isActive()).toBe(true);
    });

    test("should handle synchronous handler errors gracefully", async () => {
      const redis = createMockRedis();

      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      let errorThrown = false;

      await pubsub.subscribe(() => {
        errorThrown = true;
        throw new Error("Synchronous handler error");
      });

      const count = await pubsub.publish({ message: "test" });

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(count).toBe(1);

      expect(errorThrown).toBe(true);

      expect(pubsub.isActive()).toBe(true);
    });

    test("should clean up handler on unsubscribe", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      let callCount = 0;

      await pubsub.subscribe(async () => {
        callCount++;
      });

      await pubsub.publish({ message: "message1" });
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(callCount).toBe(1);

      await pubsub.unsubscribe();

      await pubsub.subscribe(async () => {
        callCount += 10;
      });

      await pubsub.publish({ message: "message2" });
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(callCount).toBe(11); // Old handler not called, new one adds 10
    });
  });

  describe("Lifecycle", () => {
    test("should unsubscribe one handler without affecting others", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      const handler1Messages: string[] = [];
      const handler2Messages: string[] = [];

      const unsubscribeHandler1 = await pubsub.subscribe(async (message) => {
        handler1Messages.push(message.message);
      });

      await pubsub.subscribe(async (message) => {
        handler2Messages.push(message.message);
      });

      await unsubscribeHandler1();

      await pubsub.publish({ message: "fanout" });
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(handler1Messages).toHaveLength(0);
      expect(handler2Messages).toEqual(["fanout"]);
      expect(pubsub.isActive()).toBe(true);
    });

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

      const results = await Promise.allSettled([
        pubsub.unsubscribe(),
        pubsub.unsubscribe(),
      ]);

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

    test("should not report active while subscribe is in flight", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      redis.blockNextSubscribe();

      const subscribePromise = pubsub.subscribe(async () => {});

      await Promise.resolve();

      expect(pubsub.isActive()).toBe(false);

      await expect(pubsub.unsubscribe()).rejects.toMatchObject({
        name: "UnsubscribeError",
        message: "Not subscribed",
      });

      redis.unblockNextSubscribe();

      await subscribePromise;
      expect(pubsub.isActive()).toBe(true);
    });

    test("should serialize subscribe while unsubscribe is in flight", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      const received: string[] = [];

      const unsubscribeHandler = await pubsub.subscribe(async () => {});

      redis.blockNextUnsubscribe();

      const unsubscribePromise = unsubscribeHandler();
      const subscribePromise = pubsub.subscribe(async (message) => {
        received.push(message.message);
      });

      let subscribeResolved = false;

      subscribePromise.then(() => {
        subscribeResolved = true;
      });

      await Promise.resolve();

      expect(subscribeResolved).toBe(false);

      redis.unblockNextUnsubscribe();

      await unsubscribePromise;

      await subscribePromise;

      const count = await pubsub.publish({
        message: "after-race",
      });

      expect(count).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(received).toEqual(["after-race"]);
      expect(redis.getUnsubscribeCallCount("test")).toBe(1);
      expect(redis.getSubscribeCallCount("test")).toBe(2);
    });

    test("should remove new handler when in-flight subscribe fails", async () => {
      const redis = createMockRedis();
      const pubsub = new PubSub<{ message: string }>({
        subscriber: redis,
        publisher: redis,
        channel: "test",
      });

      const failed: string[] = [];
      const kept: string[] = [];

      redis.blockNextSubscribe();

      const subscribePromise = pubsub.subscribe(async ({ message }) => {
        failed.push(message);
      });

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

      await pubsub.subscribe(async ({ message }) => {
        kept.push(message);
      });
      await pubsub.publish({ message: "after-failure" });
      await Bun.sleep(10);

      expect(kept).toEqual(["after-failure"]);
      expect(failed).toEqual([]);
    });
  });
});
