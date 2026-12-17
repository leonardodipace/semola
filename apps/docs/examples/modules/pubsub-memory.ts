export const delivered: string[] = [];

// #region memory
import { PubSub } from "semola/pubsub";

type Notice = { userId: string; text: string };

// Same API without Redis, for one process and for tests.
const notices = new PubSub<Notice>({
  transport: "memory",
  channel: "notices",
});

await notices.subscribe(async (notice) => {
  delivered.push(`${notice.userId}: ${notice.text}`);
});

await notices.publish({ userId: "u_1", text: "Welcome aboard" });
// #endregion
export { notices };
