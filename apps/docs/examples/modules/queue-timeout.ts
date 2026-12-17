export const aborted: string[] = [];
export const gaveUp: string[] = [];

// Stands in for a slow upstream call that honors an AbortSignal,
// as fetch does.
const render = (url: string, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, 5_000);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      aborted.push(url);
      reject(signal?.reason);
    });
  });

// #region timeout
import { redis } from "./redis-client.js";
import { Queue } from "semola/queue";

export const thumbnails = new Queue<{ url: string }>({
  name: "thumbnails",
  redis,
  timeout: 200,
  retries: 0,
  handler: async (data, signal) => {
    // The queue aborts `signal` when the job runs past `timeout`.
    // A handler that ignores it keeps running after the timeout.
    await render(data.url, signal);
  },
  onError: ({ job, lastError }) => {
    gaveUp.push(`${job.data.url}: ${lastError}`);
  },
});

process.on("SIGTERM", async () => {
  // Stop polling and wait for running handlers (up to `timeout`; their
  // signals are not aborted). A job popped but not
  // started returns after visibilityTimeoutMs (default 60s or more).
  await thumbnails.stop();
  process.exit(0);
});
// #endregion
