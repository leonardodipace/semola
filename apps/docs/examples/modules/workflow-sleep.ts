export const sent: string[] = [];
const sendEmail = async (to: string, template: string) => {
  sent.push(`${to} ${template}`);
};

// #region sleep
import { redis } from "./redis-client.js";
import { defineWorkflow } from "semola/workflow";

const DAY = 24 * 60 * 60 * 1000;

export const trial = defineWorkflow<{ email: string }, { reminded: true }>({
  name: "trial-reminders",
  redis,
  concurrency: 100,
  handler: async ({ input, step, sleep }) => {
    await step("welcome", () => sendEmail(input.email, "welcome"));

    // Durable: survives restarts and deploys. releaseSlot hands the
    // concurrency slot to another run while this one waits.
    await sleep(12 * DAY, { releaseSlot: true });

    await step("trial-ending", () => sendEmail(input.email, "trial-ending"));

    return { reminded: true };
  },
});

// start() throws WorkflowStoreError on an id that exists, so a retried
// sign-up cannot start a second trial. Catch it if the retry should succeed.
export const signUp = (userId: string, email: string) =>
  trial.start({ email }, { executionId: `trial-${userId}` });
// #endregion
const { executionId } = await signUp(`u_${Date.now()}`, "ada@example.com");
export { executionId };
