// #region toolkit
import { Api } from "semola/api";
import { PubSub } from "semola/pubsub";
import { Queue } from "semola/queue";
import { email, object, string } from "semola/schema";
import { defineWorkflow } from "semola/workflow";
import { db, mailer, redis, subscriber, warehouse } from "./services.js";

type Receipt = { orderId: string; to: string };

const receipts = new Queue<Receipt>({
  name: "receipts",
  redis,
  retries: 3,
  handler: ({ orderId, to }) => mailer.send(to, `Order ${orderId} shipped`),
});

const shipped = new PubSub<{ orderId: string }>({
  publisher: redis,
  subscriber,
  channel: "orders:shipped",
});

const fulfil = defineWorkflow<Receipt, { ok: true }>({
  name: "fulfil-order",
  redis,
  handler: async ({ input, step }) => {
    const { orderId } = input;
    await step("reserve-stock", () => warehouse.reserve(orderId));
    await step("print-label", () => warehouse.label(orderId));
    await step("send-receipt", () => receipts.enqueue(input));
    await step("announce", () => shipped.publish({ orderId }));
    return { ok: true };
  },
});

export const api = new Api();

api.defineRoute({
  path: "/orders",
  method: "POST",
  request: { body: object({ sku: string(), email: email() }) },
  response: { 202: object({ id: string() }) },
  handler: async (c) => {
    const order = await db.orders.create({ data: c.req.body });
    await fulfil.start({ orderId: order.id, to: order.email });
    return c.json(202, { id: order.id });
  },
});
// #endregion

export { fulfil, receipts, shipped };
