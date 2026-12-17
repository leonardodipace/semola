// #region workflow
import { defineWorkflow } from "semola/workflow";

const redis = new Bun.RedisClient("redis://localhost:6379");

const onboard = defineWorkflow<{ email: string }, { accountId: string }>({
  name: "onboard-user",
  redis,
  handler: async ({ input, step }) => {
    // Each step's result is saved in Redis. A resumed run skips finished steps.
    const account = await step("create-account", async () => {
      return { id: crypto.randomUUID() };
    });
    await step("send-welcome", async () => console.log(`Welcome, ${input.email}`));
    return { accountId: account.id };
  },
});

const run = await onboard.startSync({ email: "ada@example.com" });
console.log(run.status, run.result);

await onboard.stop();
redis.close();
// #endregion

export { run };
