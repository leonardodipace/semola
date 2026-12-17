// #region policy
import { eq, Policy } from "semola/policy";

type Invoice = { ownerId: string; status: "draft" | "sent" | "paid" };

export const invoices = new Policy<Invoice>();

invoices.allow({
  action: ["read", "update"],
  conditions: { ownerId: eq("u_1") },
});
invoices.forbid({
  action: "update",
  conditions: { status: eq("paid") },
  reason: "Paid invoices are immutable",
});

const decision = invoices.can("update", { ownerId: "u_1", status: "paid" });
// decision.allowed === false, decision.reason === "Paid invoices are immutable"
// #endregion
export { decision };
