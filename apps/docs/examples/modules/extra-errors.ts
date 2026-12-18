export const attempts: number[] = [];
let calls = 0;
const chargeCard = async (amount: number) => {
  calls++;
  if (amount > 10_000) throw new CardDeclinedError("limit exceeded");
  if (calls < 2) throw new Error("gateway timeout");
  return { id: `ch_${calls}`, amount };
};

// #region extra
import { createRetry } from "semola/extra";

class CardDeclinedError extends Error {}

const charge = (amount: number) =>
  createRetry({
    input: () => chargeCard(amount),
    maxRetries: 3,
    backoff: { baseDelay: 100, maxDelay: 2_000 },
    // A declined card stays declined: fail at once instead of retrying.
    retryOnError: ({ error }) => !(error instanceof CardDeclinedError),
    onFailedAttempt: ({ attempt, nextRetryDelayMs }) => {
      attempts.push(attempt);
      console.warn(`charge attempt ${attempt} failed, next in ${nextRetryDelayMs}ms`);
    },
  })();

const paid = await charge(4_900);
// { ok: true, result: { id: "ch_2", amount: 4900 } } after one timeout
// #endregion
export { CardDeclinedError, charge, paid };
