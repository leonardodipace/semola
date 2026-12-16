export const delivered: string[] = [];
let smtpUp = false;

const sendWelcomeEmail = async (to: string) => {
  if (!smtpUp) {
    smtpUp = true;
    throw new Error("SMTP timeout");
  }

  delivered.push(to);
};

// #region queue
import { redis } from "./redis-client.js";
import { Queue } from "semola/queue";

type WelcomeEmail = { to: string; name: string };

export const emails = new Queue<WelcomeEmail>({
  name: "welcome-emails",
  redis,
  concurrency: 4,
  retries: 3,
  retryBackoff: { baseDelay: 50, multiplier: 2, maxDelay: 5_000 },
  handler: async (data) => {
    await sendWelcomeEmail(data.to);
  },
  onRetry: ({ job, retriesRemaining }) => {
    console.warn(`retrying ${job.id}, ${retriesRemaining} left`);
  },
});

await emails.enqueue({ to: "ada@example.com", name: "Ada" });
// #endregion
