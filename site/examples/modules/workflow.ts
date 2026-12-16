export const ledger: string[] = [];
const reserveStock = async (orderId: string) => {
  ledger.push(`reserve ${orderId}`);
  return { reservationId: `res_${orderId}` };
};
const releaseStockForOrder = async (orderId: string) => {
  ledger.push(`release ${orderId}`);
};
const refundIfCharged = async (idempotencyKey: string) => {
  ledger.push(`refund ${idempotencyKey.slice("checkout:".length)}`);
};
const chargeCard = async (orderId: string, _options: { idempotencyKey: string }) => {
  ledger.push(`charge ${orderId}`);
  if (orderId.startsWith("declined")) {
    return false;
  }
  return true;
};

// #region workflow
import { redis } from "./redis-client.js";
import { defineWorkflow } from "semola/workflow";

class CardDeclinedError extends Error {
  override name = "CardDeclinedError";
}

export const checkout = defineWorkflow<{ orderId: string }, { paid: true }>({
  name: "checkout",
  redis,
  // The default is 1: one running execution across every replica.
  concurrency: 50,
  errors: [CardDeclinedError],
  handler: async ({ input, step }) => {
    await step("reserve-stock", () => reserveStock(input.orderId), {
      // Runs for every started step, finished or not. Release by order id,
      // so a reservation made by a failed attempt is released too.
      compensate: () => releaseStockForOrder(input.orderId),
    });

    await step("charge-card", async ({ fail }) => {
      // A retried step charges again: let the provider deduplicate it.
      const paid = await chargeCard(input.orderId, {
        idempotencyKey: `checkout:${input.orderId}`,
      });

      if (!paid) {
        fail(new CardDeclinedError(`card declined for ${input.orderId}`));
      }
    }, {
      // The provider may have charged before a later attempt failed.
      compensate: () => refundIfCharged(`checkout:${input.orderId}`),
    });

    return { paid: true };
  },
});

const orderId = "declined-42";
const run = await checkout.startSync(
  { orderId },
  // A retried request with the same id waits on the first run.
  { executionId: `checkout-${orderId}`, timeoutMs: 30_000 },
);

if (run.status === "timeout") {
  // Still running: answer 202 and poll checkout.get(run.executionId).
} else if (run.error instanceof CardDeclinedError) {
  // Both steps were already undone, newest first.
}
// #endregion
export { CardDeclinedError, run };
