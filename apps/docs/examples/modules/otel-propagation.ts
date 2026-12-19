// #region propagation
import { extract, inject, Otel } from "semola/otel";

export const otel = new Otel({
  serviceName: "checkout",
  export: { type: "otlp-http", url: "http://localhost:4318" },
  enabled: process.env.OTEL_ENABLED === "1",
});

const tracer = otel.tracer("checkout");

// Continue the caller's trace, then pass it to the next service.
export const handle = (request: Request) =>
  tracer.startActiveSpan(
    "charge",
    async () => {
      const headers: Record<string, string> = {};
      inject(headers);
      return fetch("http://payments.internal/charge", { method: "POST", headers });
    },
    { parent: extract(request.headers), kind: "server" },
  );
// #endregion
