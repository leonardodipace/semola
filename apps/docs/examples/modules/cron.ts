export const runs: string[] = [];
const deleteExpiredSessions = async () => {
  runs.push("sweep");
};

// #region cron
import { Cron } from "semola/cron";
import { mightThrow } from "semola/errors";

// Runs on every replica. Use CronDistributed for once per tick.
export const sweep = new Cron({
  name: "expired-sessions",
  schedule: "*/15 * * * *",
  handler: async () => {
    // A throw here is an unhandled rejection, which exits the process.
    const [error] = await mightThrow(deleteExpiredSessions());
    if (error) console.error("expired-sessions failed", error);
  },
});

sweep.run();
// #endregion
