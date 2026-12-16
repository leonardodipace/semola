import { redis } from "./redis-client.js";

export const reports: string[] = [];
const sendReport = async () => {
  reports.push("sent");
};

// #region distributed
import { CronDistributed } from "semola/cron";

// Every replica schedules it. One replica runs each tick.
export const report = new CronDistributed({
  name: "daily-report",
  schedule: "@daily",
  redis,
  handler: async () => {
    await sendReport();
  },
});

report.run();
// #endregion
