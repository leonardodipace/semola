// #region jobs
import { Queue } from "semola/queue";

const redis = new Bun.RedisClient("redis://localhost:6379");

// Workers start with the queue. A job that throws retries with backoff.
const emails = new Queue<{ to: string }>({
  name: "signup-emails",
  redis,
  retries: 3,
  handler: async ({ to }) => {
    console.log(`Sending a welcome email to ${to}`);
  },
});

await emails.enqueue({ to: "ada@example.com" });
// #endregion

export { emails, redis };
