// #region otel
import { Otel } from "semola/otel";

export const otel = new Otel({
  serviceName: "billing",
  export: { type: "otlp-http", url: "http://localhost:4318" },
  enabled: process.env.OTEL_ENABLED === "1",
});

const tracer = otel.tracer("invoices");

await tracer.startActiveSpan("send-invoice", async (span) => {
  span.setAttribute("invoice.id", "inv_7");
});
// #endregion
