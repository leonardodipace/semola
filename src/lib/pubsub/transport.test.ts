import { describe, expect, test } from "bun:test";
import { memoryTransport } from "./transport.js";

type Handler = (message: string, channel: string) => void | Promise<void>;

describe("memoryTransport", () => {
  test("delivers to every subscriber on the channel", async () => {
    const received: string[] = [];
    const first: Handler = (message) => {
      received.push(`a:${message}`);
    };
    const second: Handler = (message) => {
      received.push(`b:${message}`);
    };

    await memoryTransport.subscribe("hub-fanout", first);
    await memoryTransport.subscribe("hub-fanout", second);

    const count = await memoryTransport.publish("hub-fanout", "ping");

    expect(count).toBe(2);
    expect(received).toEqual(["a:ping", "b:ping"]);

    await memoryTransport.unsubscribe("hub-fanout", first);
    await memoryTransport.unsubscribe("hub-fanout", second);
  });

  test("unsubscribe removes only that handler", async () => {
    const received: string[] = [];
    const first: Handler = (message) => {
      received.push(`a:${message}`);
    };
    const second: Handler = (message) => {
      received.push(`b:${message}`);
    };

    await memoryTransport.subscribe("hub-partial", first);
    await memoryTransport.subscribe("hub-partial", second);
    await memoryTransport.unsubscribe("hub-partial", first);

    const count = await memoryTransport.publish("hub-partial", "ping");

    expect(count).toBe(1);
    expect(received).toEqual(["b:ping"]);

    await memoryTransport.unsubscribe("hub-partial", second);
  });

  test("handler rejection does not stop sibling handlers or fail publish", async () => {
    const received: string[] = [];
    const bad: Handler = async () => {
      throw new Error("boom");
    };
    const good: Handler = (message) => {
      received.push(message);
    };

    await memoryTransport.subscribe("hub-reject", bad);
    await memoryTransport.subscribe("hub-reject", good);

    const count = await memoryTransport.publish("hub-reject", "ping");

    expect(count).toBe(2);
    expect(received).toEqual(["ping"]);

    await memoryTransport.unsubscribe("hub-reject", bad);
    await memoryTransport.unsubscribe("hub-reject", good);
  });
});
