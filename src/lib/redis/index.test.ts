import { afterAll, describe, expect, test } from "bun:test";
import { PubSub } from "../pubsub/index.js";
import {
  type Connect,
  closeClients,
  connectBun,
  connectIoredis,
  connectNodeRedis,
  connectValkeyGlide,
  GLIDE_UNAVAILABLE,
  SEMOLA_REDIS_URL,
} from "./integration-helpers.js";

afterAll(closeClients);

const clients: [string, Connect][] = [
  ["Bun.RedisClient", connectBun],
  ["ioredis", connectIoredis()],
  ["ioredis with keyPrefix", connectIoredis({ keyPrefix: "app:" })],
  ["node-redis", connectNodeRedis],
];

if (!GLIDE_UNAVAILABLE) clients.push(["Valkey GLIDE", connectValkeyGlide]);

describe.skipIf(!SEMOLA_REDIS_URL)("Semola modules on every client", () => {
  for (const [name, connect] of clients) {
    describe(name, () => {
      test("pubsub delivers a published message", async () => {
        const options = {
          publisher: await connect(),
          subscriber: await connect(),
          channel: `semola:${crypto.randomUUID()}`,
        };
        const events = new PubSub<{ hello: string }>(options);
        const received = Promise.withResolvers<{ hello: string }>();

        await events.subscribe(received.resolve);
        await events.publish({ hello: "world" });

        expect(await received.promise).toEqual({ hello: "world" });

        await events.unsubscribe();
      });
    });
  }
});
