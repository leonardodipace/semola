import { afterAll, describe, expect, test } from "bun:test";
import {
  closeClients,
  connectValkeyGlide,
  createValkeyGlide,
  GLIDE_UNAVAILABLE,
  SEMOLA_REDIS_URL,
  subscriberTests,
  uniqueName,
} from "./integration-helpers.js";
import { fromValkeyGlide } from "./valkey-glide.js";

afterAll(closeClients);

describe.skipIf(!SEMOLA_REDIS_URL || GLIDE_UNAVAILABLE)(
  "fromValkeyGlide",
  () => {
    subscriberTests(connectValkeyGlide);

    test("rejects subscribe when the client has its own pubsub callback", async () => {
      const { GlideClientConfiguration } = await import("@valkey/valkey-glide");
      const exact = GlideClientConfiguration.PubSubChannelModes.Exact;
      const client = await createValkeyGlide({
        pubsubSubscriptions: {
          channelsAndPatterns: { [exact]: new Set([uniqueName()]) },
          callback: () => {},
        },
      });

      await expect(
        fromValkeyGlide(client).subscribe(uniqueName(), () => {}),
      ).rejects.toMatchObject({ name: "ConfigurationError" });
    });
  },
);
