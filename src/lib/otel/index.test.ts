import { describe, expect, test } from "bun:test";
import { ExportError, InvalidOptionsError } from "./errors.js";
import { extract, inject, Otel } from "./index.js";
import {
  baseOptions,
  createFailingPathFetch,
  createMockFetch,
  createTogglePathFetch,
  type FetchCall,
  parseBody,
  pathCallCount,
  resolveUrl,
  signalBody,
  traceSpans,
} from "./test-fixtures.js";
import type { OtelOptions } from "./types.js";
import { HISTOGRAM_EXPLICIT_BOUNDS } from "./types.js";

describe("Otel cross-cutting traces", () => {
  test("groups spans by instrumentation scope", async () => {
    const { fetch, calls } = createMockFetch();
    const otel = new Otel(baseOptions(fetch));

    await otel.tracer("a", "1").startActiveSpan("sa", async () => {});
    await otel.tracer("b", "2").startActiveSpan("sb", async () => {});
    await otel.shutdown();

    const scopes = signalBody(calls, "traces").resourceSpans[0]
      .scopeSpans as Array<{ scope: { name: string } }>;
    expect(scopes.length).toBe(2);
    expect(scopes.map((scope) => scope.scope.name).sort()).toEqual(["a", "b"]);
  });
});

describe("Otel sampling", () => {
  test("sampleRatio and remote parent flags", async () => {
    const dropped = createMockFetch();
    const droppedOtel = new Otel({
      ...baseOptions(dropped.fetch),
      sampleRatio: 0,
    });
    await droppedOtel.tracer("app").startActiveSpan("dropped", async () => {});
    await droppedOtel.shutdown();
    expect(pathCallCount(dropped.calls, "/v1/traces")).toBe(0);

    const keep = createMockFetch();
    const keepOtel = new Otel({ ...baseOptions(keep.fetch), sampleRatio: 0 });
    await keepOtel.tracer("app").startActiveSpan("child", async () => {}, {
      parent: extract({
        traceparent: `00-${"a".repeat(32)}-${"b".repeat(16)}-01`,
      }),
    });
    await keepOtel.shutdown();
    expect(traceSpans(keep.calls)[0]?.parentSpanId).toBe("b".repeat(16));

    const unsampled = createMockFetch();
    const unsampledOtel = new Otel({
      ...baseOptions(unsampled.fetch),
      sampleRatio: 1,
    });
    await unsampledOtel.tracer("app").startActiveSpan("child", async () => {}, {
      parent: extract({
        traceparent: `00-${"c".repeat(32)}-${"d".repeat(16)}-00`,
      }),
    });
    await unsampledOtel.tracer("app").startActiveSpan(
      "root",
      async () => {
        await unsampledOtel
          .tracer("app")
          .startActiveSpan("nested", async () => {});
      },
      {
        parent: extract({
          traceparent: `00-${"e".repeat(32)}-${"f".repeat(16)}-00`,
        }),
      },
    );
    await unsampledOtel.shutdown();
    expect(pathCallCount(unsampled.calls, "/v1/traces")).toBe(0);

    const fractional = createMockFetch();
    const fractionalOtel = new Otel({
      ...baseOptions(fractional.fetch),
      sampleRatio: 0.5,
    });
    for (let index = 0; index < 40; index++) {
      await fractionalOtel
        .tracer("app")
        .startActiveSpan(`root-${index}`, async () => {});
    }
    await fractionalOtel.shutdown();
    expect(pathCallCount(fractional.calls, "/v1/traces")).toBe(1);
    expect(traceSpans(fractional.calls).length).toBeGreaterThan(0);
    expect(traceSpans(fractional.calls).length).toBeLessThan(40);
  });
});

const flatMetrics = (calls: FetchCall[], callIndex = -1) => {
  const metricCalls = calls.filter((call) => call.url.endsWith("/v1/metrics"));
  const index = callIndex < 0 ? metricCalls.length + callIndex : callIndex;
  const scopes = parseBody(metricCalls[index]).resourceMetrics[0]
    .scopeMetrics as Array<{
    metrics: Array<{
      name: string;
      sum?: { isMonotonic: boolean; dataPoints: Array<{ asDouble: number }> };
      histogram?: {
        dataPoints: Array<{
          count: string;
          sum: number;
          min: number;
          max: number;
          explicitBounds: number[];
          bucketCounts: string[];
        }>;
      };
    }>;
  }>;

  return scopes.flatMap((scope) => scope.metrics);
};

describe("Otel metrics and logs integration", () => {
  test("exports metric bodies cumulative buckets and attribute series", async () => {
    const { fetch, calls } = createMockFetch();
    const otel = new Otel(baseOptions(fetch));
    const meter = otel.meter("metrics");

    meter.createCounter("orders.paid").add(2, { currency: "USD" });
    meter.createUpDownCounter("queue.depth").add(-1);
    meter
      .createHistogram("charge.duration_ms")
      .record(12, { region: "us-east" });

    const counter = otel.meter("m").createCounter("hits");
    counter.add(1);
    await otel.flushAll();
    counter.add(2);
    await otel.flushAll();

    const hist = otel.meter("m").createHistogram("latency");
    hist.record(3);
    hist.record(40);
    hist.record(2000);

    const byAttr = otel.meter("m").createCounter("by_attr");
    byAttr.add(1, { route: "/a" });
    byAttr.add(2, { route: "/b" });
    await otel.shutdown();

    const first = flatMetrics(calls, 0);
    const second = flatMetrics(calls, 1);
    const last = flatMetrics(calls, -1);

    expect(
      first.find((metric) => metric.name === "orders.paid")?.sum?.isMonotonic,
    ).toBe(true);
    expect(
      first.find((metric) => metric.name === "orders.paid")?.sum?.dataPoints[0]
        ?.asDouble,
    ).toBe(2);
    expect(
      first.find((metric) => metric.name === "queue.depth")?.sum?.isMonotonic,
    ).toBe(false);
    expect(
      first.find((metric) => metric.name === "charge.duration_ms")?.histogram
        ?.dataPoints[0]?.explicitBounds,
    ).toEqual([...HISTOGRAM_EXPLICIT_BOUNDS]);

    expect(
      first.find((metric) => metric.name === "hits")?.sum?.dataPoints[0]
        ?.asDouble,
    ).toBe(1);
    expect(
      second.find((metric) => metric.name === "hits")?.sum?.dataPoints[0]
        ?.asDouble,
    ).toBe(3);

    const latency = last.find((metric) => metric.name === "latency")?.histogram
      ?.dataPoints[0];
    expect(latency?.count).toBe("3");
    expect(latency?.sum).toBe(2043);
    expect(latency?.min).toBe(3);
    expect(latency?.max).toBe(2000);

    expect(
      last.find((metric) => metric.name === "by_attr")?.sum?.dataPoints.length,
    ).toBe(2);
  });

  test("log correlation fractional timestamp and propagation", async () => {
    const { fetch, calls } = createMockFetch();
    const otel = new Otel(baseOptions(fetch));

    await otel.tracer("app").startActiveSpan("work", async () => {
      otel.logger("app").emit({
        severityText: "INFO",
        body: "hello",
        attributes: { attempt: 1 },
      });
    });
    otel.logger("app").emit({ severityText: "DEBUG", body: "alone" });
    otel.logger("app").emit({
      severityText: "INFO",
      body: "ts",
      timestamp: 1_700_000_000_000.5,
    });

    const parent = extract({
      traceparent: `00-${"a".repeat(32)}-${"b".repeat(16)}-01`,
      tracestate: "cong=1",
      baggage: "userId=42",
    });
    await otel.tracer("app").startActiveSpan(
      "with-state",
      async () => {
        const outbound: Record<string, string> = {};
        inject(outbound);
        expect(outbound.tracestate).toBe("cong=1");
        expect(outbound.baggage).toBe("userId=42");
      },
      { parent },
    );

    await otel.shutdown();

    const records = signalBody(calls, "logs").resourceLogs[0].scopeLogs[0]
      .logRecords as Array<{
      traceId?: string;
      spanId?: string;
      severityText: string;
      body: { stringValue: string };
      timeUnixNano: string;
    }>;

    expect(records[0]?.traceId).toBeDefined();
    expect(records[0]?.spanId).toBeDefined();
    expect(records[0]?.body.stringValue).toBe("hello");
    expect(records[1]?.traceId).toBeUndefined();
    expect(String(records[2]?.timeUnixNano).endsWith("500000")).toBe(true);
    expect(
      traceSpans(calls).find((span) => span.name === "with-state")?.traceState,
    ).toBe("cong=1");
  });
});

describe("Otel export integration", () => {
  test("headers url shaping and independent signal export", async () => {
    const headed = createMockFetch();
    const authHeader = "Authorization";
    const headedOtel = new Otel({
      ...baseOptions(headed.fetch),
      export: {
        type: "otlp-http",
        url: "http://collector:4318",
        headers: { [authHeader]: "Bearer test-token" },
      },
    });
    await headedOtel.tracer("app").startActiveSpan("h", async () => {});
    await headedOtel.shutdown();
    const headers = headed.calls.find((call) => call.url.endsWith("/v1/traces"))
      ?.init?.headers as Record<string, string>;
    expect(headers[authHeader]).toBe("Bearer test-token");
    expect(headers["Content-Type"]).toBe("application/json");

    const slash = createMockFetch();
    const slashOtel = new Otel({
      ...baseOptions(slash.fetch),
      export: { type: "otlp-http", url: "http://collector:4318/" },
    });
    await slashOtel.tracer("app").startActiveSpan("slash", async () => {});
    await slashOtel.shutdown();
    expect(
      slash.calls.some(
        (call) => call.url === "http://collector:4318/v1/traces",
      ),
    ).toBe(true);

    const prefix = createMockFetch();
    const prefixOtel = new Otel({
      ...baseOptions(prefix.fetch),
      export: { type: "otlp-http", url: "http://collector:4318/otlp" },
    });
    await prefixOtel.tracer("app").startActiveSpan("prefixed", async () => {});
    await prefixOtel.shutdown();
    expect(
      prefix.calls.some(
        (call) => call.url === "http://collector:4318/otlp/v1/traces",
      ),
    ).toBe(true);

    const failing = createFailingPathFetch("/v1/traces");
    const failingOtel = new Otel(baseOptions(failing.fetch));
    await failingOtel.tracer("app").startActiveSpan("both", async () => {
      failingOtel
        .logger("app")
        .emit({ severityText: "ERROR", body: "keep-me" });
    });
    await expect(failingOtel.shutdown()).rejects.toBeInstanceOf(ExportError);
    expect(failing.calls.some((call) => call.url.endsWith("/v1/traces"))).toBe(
      true,
    );
    expect(failing.calls.some((call) => call.url.endsWith("/v1/logs"))).toBe(
      true,
    );
  });

  test("queue drop non-retryable drop and requeues", async () => {
    const queued = createMockFetch();
    const queuedOtel = new Otel({
      ...baseOptions(queued.fetch),
      maxQueueSize: 2,
    });
    await queuedOtel.tracer("app").startActiveSpan("old", async () => {});
    await queuedOtel.tracer("app").startActiveSpan("mid", async () => {});
    await queuedOtel.tracer("app").startActiveSpan("new", async () => {});
    await queuedOtel.shutdown();
    const names = traceSpans(queued.calls).map((span) => span.name);
    expect(names.includes("old")).toBe(false);
    expect(names).toEqual(expect.arrayContaining(["mid", "new"]));

    const calls: FetchCall[] = [];
    const badFetch = async (
      url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const resolved = resolveUrl(url);
      calls.push({ url: resolved, init });

      if (resolved.endsWith("/v1/traces")) {
        return new Response(null, { status: 400 });
      }

      return new Response(null, { status: 200 });
    };
    const dropOtel = new Otel(baseOptions(badFetch as typeof fetch));
    await dropOtel.tracer("app").startActiveSpan("drop-me", async () => {});
    await expect(dropOtel.shutdown()).rejects.toBeInstanceOf(ExportError);
    await dropOtel.shutdown();
    expect(pathCallCount(calls, "/v1/traces")).toBe(1);

    const traces = createTogglePathFetch("/v1/traces");
    const tracesOtel = new Otel(baseOptions(traces.fetch));
    await tracesOtel.tracer("app").startActiveSpan("retry-me", async () => {});
    await expect(tracesOtel.shutdown()).rejects.toBeInstanceOf(ExportError);
    traces.recover();
    await tracesOtel.shutdown();
    expect(pathCallCount(traces.calls, "/v1/traces")).toBe(4);
    expect(
      traceSpans(traces.calls).some((span) => span.name === "retry-me"),
    ).toBe(true);

    const logs = createTogglePathFetch("/v1/logs");
    const logsOtel = new Otel(baseOptions(logs.fetch));
    logsOtel.logger("app").emit({ severityText: "WARN", body: "keep-log" });
    await expect(logsOtel.flushAll()).rejects.toBeInstanceOf(ExportError);
    logs.recover();
    await logsOtel.flushAll();
    await logsOtel.shutdown();
    expect(pathCallCount(logs.calls, "/v1/logs")).toBe(4);
    expect(
      parseBody(logs.calls.filter((call) => call.url.endsWith("/v1/logs"))[3])
        .resourceLogs[0].scopeLogs[0].logRecords[0].body.stringValue,
    ).toBe("keep-log");

    const metrics = createTogglePathFetch("/v1/metrics");
    const metricsOtel = new Otel(baseOptions(metrics.fetch));
    metricsOtel.meter("m").createCounter("hits").add(3);
    await expect(metricsOtel.flushAll()).rejects.toBeInstanceOf(ExportError);
    metrics.recover();
    await metricsOtel.flushAll();
    expect(pathCallCount(metrics.calls, "/v1/metrics")).toBe(4);
    expect(
      parseBody(
        metrics.calls.filter((call) => call.url.endsWith("/v1/metrics"))[3],
      ).resourceMetrics[0].scopeMetrics[0].metrics[0].sum.dataPoints[0]
        .asDouble,
    ).toBe(3);
    await metricsOtel.shutdown();
  });
});

describe("Otel constructor and lifecycle edges", () => {
  test("rejects invalid options", () => {
    const { fetch } = createMockFetch();
    const invalid: Array<Partial<OtelOptions>> = [
      { serviceName: "  " },
      { export: { type: "otlp-http", url: "" } },
      { sampleRatio: -0.1 },
      { sampleRatio: 1.1 },
      { sampleRatio: Number.NaN },
      { flushIntervalMs: 0 },
      { flushIntervalMs: Number.NaN },
      { flushIntervalMs: Number.POSITIVE_INFINITY },
      { shutdownTimeoutMs: -1 },
      { shutdownTimeoutMs: Number.NaN },
      { maxQueueSize: 0 },
      { maxQueueSize: 1.5 },
    ];

    for (const overrides of invalid) {
      expect(() => {
        new Otel({ ...baseOptions(fetch), ...overrides });
      }).toThrow(InvalidOptionsError);
    }
  });
});
