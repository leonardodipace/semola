// #region workflow
import { defineWorkflow } from "semola/workflow";

const log = (step: string) => console.log(`[pid ${process.pid}] ${step}`);

const redis = new Bun.RedisClient(
  process.env.REDIS_URL ?? "redis://localhost:6379",
);

export const fulfil = defineWorkflow<{ orderId: string }, { shipped: true }>({
  name: "fulfil-order",
  redis,
  lockTTL: 2_000,
  handler: async ({ step }) => {
    await step("reserve-stock", async () => log("reserve-stock"));
    await step("charge-card", async () => log("charge-card"));
    await step("print-label", async () => {
      log("print-label");

      if (process.env.CRASH === "1") {
        process.exit(1);
      }
    });
    await step("notify-customer", async () => log("notify-customer"));

    return { shipped: true };
  },
});
// #endregion

// The crash run and the run that resumes it share this id. Set EXECUTION_ID to start a new order.
const executionId = process.env.EXECUTION_ID ?? "order-1";

if (process.env.CRASH === "1") {
  await fulfil.start({ orderId: "o_1" }, { executionId });
} else {
  const run = await fulfil.startSync({ orderId: "o_1" }, { executionId });
  console.log(`[pid ${process.pid}] ${run.status}`);
  await fulfil.stop();
  process.exit(0);
}
