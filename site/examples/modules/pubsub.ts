export const received: string[] = [];

// #region pubsub
import { PubSub } from "semola/pubsub";
// Two connections: a subscribed Redis connection cannot publish.
import { redis as publisher, subscriber } from "./redis-client.js";

type OrderEvent = { orderId: string; status: "paid" | "shipped" };

const orders = new PubSub<OrderEvent>({
  publisher,
  subscriber,
  channel: "orders",
});

// At most once: a subscriber that is down or reconnecting misses
// messages, and errors thrown here are swallowed.
const unsubscribe = await orders.subscribe(async (event) => {
  received.push(`${event.orderId} ${event.status}`);
});

await orders.publish({ orderId: "o_42", status: "shipped" });
// #endregion
export { unsubscribe };
