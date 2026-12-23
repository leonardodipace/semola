export const GROUPS = ["HTTP and jobs", "Data and auth", "Utilities"] as const;

type ModuleInfo = { name: string; group: (typeof GROUPS)[number]; summary: string };

export const MODULES: ModuleInfo[] = [
  { name: "api", group: "HTTP and jobs", summary: "Typed routes, validation, OpenAPI 3.1 and a client inferred from the routes themselves." },
  { name: "queue", group: "HTTP and jobs", summary: "Background jobs with retries, backoff, timeouts and reclaim from dead workers." },
  { name: "workflow", group: "HTTP and jobs", summary: "Multi-step work with durable steps, sleeps and compensation when it fails." },
  {
    name: "pubsub",
    group: "HTTP and jobs",

    summary: "Typed messages on a channel, over Redis or in memory for one process and tests.",
  },
  {
    name: "cron",
    group: "HTTP and jobs",

    summary: "Cron schedules in your process, through the OS scheduler on Bun, or once per tick across replicas.",
  },
  { name: "redis", group: "HTTP and jobs", summary: "Adapters that let ioredis, node-redis and standalone Valkey GLIDE drive every Redis module." },
  { name: "orm", group: "Data and auth", summary: "Tables in TypeScript, typed queries and generated SQL migrations." },
  { name: "cache", group: "Data and auth", summary: "Typed values in Redis with a TTL and a key prefix." },
  { name: "policy", group: "Data and auth", summary: "Allow and forbid rules over plain objects. Forbid always wins." },
  { name: "i18n", group: "Data and auth", summary: "Translations whose keys and parameters the compiler checks." },
  { name: "schema", group: "Data and auth", summary: "Standard Schema validators that also emit JSON Schema." },
  { name: "errors", group: "Utilities", summary: "Error-first tuples for code that throws or rejects." },
  { name: "logging", group: "Utilities", summary: "Prefixed loggers to the console or to rotating files." },
  { name: "otel", group: "Utilities", summary: "OTLP traces, metrics and logs over HTTP, without the OpenTelemetry SDK." },
  { name: "cli", group: "Utilities", summary: "Commands, arguments and flags validated by a schema." },
  { name: "prompts", group: "Utilities", summary: "Text, password, confirm and select prompts for the terminal." },
  { name: "extra", group: "Utilities", summary: "Retries with full-jitter backoff." },
];

type Highlight = { title: string; text: string };

type ModulePage = {
  seoTitle: string;
  description: string;
  headline: string;
  lead: string;
  imports: string[];
  requires?: string;
  runtimes: string[];
  highlights: Highlight[];
  related: string[];
};

const MODULE_PAGES: Record<string, ModulePage> = {
  api: {
    seoTitle: "semola/api: typed routes, OpenAPI 3.1 and a typed client",
    description:
      "Declare a route once with request and response schemas. semola/api infers the handler types, validates requests, builds OpenAPI 3.1 and types a fetch client from the same definition.",
    headline: "Declare a route once.",
    lead: "Request and response schemas live on the route. The handler, the OpenAPI document and the client all take their types from it.",
    imports: ["Api"],
    runtimes: ["Bun", "Node", "Deno", "Workers"],
    highlights: [
      {
        title: "Typed from the schema",
        text: "Params, query, body and headers are typed from the route. <code>c.json()</code> accepts only the statuses and shapes you declared.",
      },
      { title: "Validation built in", text: "A request that fails validation gets a 400 naming each failing field. It never reaches your handler." },
      {
        title: "OpenAPI 3.1",
        text: "<code>getOpenApiSpec()</code> builds the document from the same schemas, ready for Swagger UI, Scalar or a client generator.",
      },
      {
        title: "A client with no codegen",
        text: "<code>ApiClient</code> reads its methods and types from your routes. Rename a field and every caller fails to compile.",
      },
      { title: "Middleware and groups", text: "Middleware adds typed data to the context. Groups share a path prefix and middleware across routes." },
      { title: "Server-sent events", text: "Stream events to the client from an async generator with <code>defineSSERoute()</code>." },
    ],
    related: ["schema", "orm", "errors"],
  },
  queue: {
    seoTitle: "semola/queue: Redis background jobs with retries and reclaim",
    description:
      "A Redis-backed job queue for TypeScript with typed payloads, retries with exponential backoff, per-job timeouts with AbortSignal, and reclaim of jobs from workers that died.",
    headline: "Background jobs that come back when a worker dies.",
    lead: "A typed job queue on Redis. Jobs retry with backoff, time out with an <code>AbortSignal</code> and go back on the list when the worker holding them dies.",
    imports: ["Queue"],
    requires: "Redis",
    runtimes: ["Bun", "Node"],
    highlights: [
      { title: "Typed payloads", text: "The payload type is a type parameter, so <code>enqueue()</code> and the handler agree on its shape." },
      {
        title: "Retries with backoff",
        text: "A job that throws retries with exponential backoff until <code>retries</code> runs out, then calls <code>onError</code>.",
      },
      {
        title: "Timeouts that abort",
        text: "Each job gets an <code>AbortSignal</code>. When <code>timeout</code> passes, the queue aborts it, and a <code>fetch</code> given that signal stops too.",
      },
      { title: "Reclaim from dead workers", text: "A job held by a worker that died goes back on the list when its claim expires." },
      {
        title: "Lifecycle hooks",
        text: "<code>onSuccess</code>, <code>onRetry</code>, <code>onError</code> and <code>onParseError</code> report what happened to each job.",
      },
      { title: "Graceful shutdown", text: "<code>stop()</code> ends polling and waits for running handlers, so a deploy finishes the work in hand." },
    ],
    related: ["workflow", "redis", "cron"],
  },
  workflow: {
    seoTitle: "semola/workflow: durable workflows on Redis for TypeScript",
    description:
      "Durable multi-step workflows in TypeScript on Redis. Steps are saved as they finish, a crashed run resumes in another process, sleeps last for days, and failed runs undo finished steps.",
    headline: "Multi-step work that survives a crash.",
    lead: "Write the steps as a plain async function. Each step's result is saved in Redis, so another process can resume a run that crashed.",
    imports: ["defineWorkflow"],
    requires: "Redis",
    runtimes: ["Bun", "Node"],
    highlights: [
      { title: "Saved step by step", text: "Each step's result is saved as it finishes. A rerun skips finished steps and picks up where it stopped." },
      { title: "Recovery on its own", text: "Any process registered for the workflow picks up a run that lost its worker. You call nothing." },
      { title: "Compensation", text: "Steps can register an undo. When a run fails, started steps are compensated newest first." },
      {
        title: "Sleeps that last days",
        text: "<code>sleep()</code> survives deploys and restarts. A sleeping run holds no process and can release its concurrency slot.",
      },
      { title: "Child workflows", text: "Start a workflow from a step of another and wait for its result." },
      { title: "Concurrency by partition", text: "Cap how many runs execute at once, overall or per key such as a tenant id." },
    ],
    related: ["queue", "redis", "otel"],
  },
  orm: {
    seoTitle: "semola/orm: a typed SQL ORM for SQLite and Postgres",
    description:
      "Define tables in TypeScript and get typed queries, relations, transactions and hooks. semola/orm generates readable SQL migrations and runs on Bun.SQL, node:sqlite, pg and postgres.js.",
    headline: "Tables in TypeScript, migrations as plain SQL.",
    lead: "Define each table once. Queries are typed from the columns, relations load with <code>include</code>, and every schema change becomes a plain SQL file in your repository.",
    imports: ["createOrm", "defineTable"],
    requires: "SQLite or Postgres",
    runtimes: ["Bun", "Node"],
    highlights: [
      { title: "Tables in TypeScript", text: "Column builders set the SQL type, the constraints and the TypeScript type in one place." },
      { title: "Typed queries", text: "<code>where</code>, <code>orderBy</code> and <code>include</code> are typed from your columns and declared relations." },
      { title: "Transactions", text: "<code>$transaction</code> scopes a client to one transaction. If the function throws, everything in it rolls back." },
      { title: "Migrations as SQL", text: "The CLI writes each schema change as <code>up.sql</code> and <code>down.sql</code>, ready to review and commit." },
      { title: "Hooks per table", text: "Before hooks can patch the data on its way in. After hooks see the result." },
      { title: "Your driver", text: "Bun.SQL, node:sqlite, pg or postgres.js. Semola depends on none of them." },
    ],
    related: ["api", "schema", "cli"],
  },
  pubsub: {
    seoTitle: "semola/pubsub: typed pub/sub over Redis or in memory",
    description:
      "Publish and subscribe to typed JSON messages on a channel with semola/pubsub. Use Redis across processes or the in-memory transport for one process and tests.",
    headline: "Typed messages on a channel.",
    lead: "Publish JSON messages and subscribe with a typed handler. Use Redis to reach every process, or the memory transport for one process and for tests.",
    imports: ["PubSub"],
    requires: "Redis or in-memory",
    runtimes: ["Bun", "Node"],
    highlights: [
      { title: "Typed payloads", text: "The message type is a type parameter, so <code>publish()</code> and every handler agree on its shape." },
      { title: "Redis or in memory", text: "Redis reaches every process. The memory transport keeps the same API for one process and for tests." },
      {
        title: "Async iteration",
        text: "Read messages with <code>for await</code>. <code>listen({ signal })</code> ends the loop when the signal aborts, such as a closed request.",
      },
      {
        title: "Many handlers per channel",
        text: "Each <code>subscribe()</code> returns its own unsubscribe function. The channel subscription ends when the last handler leaves.",
      },
      {
        title: "Any Redis client",
        text: "<code>Bun.RedisClient</code> works as is. ioredis, node-redis and Valkey GLIDE work through <code>semola/redis</code>.",
      },
    ],
    related: ["redis", "api", "cache"],
  },
  cron: {
    seoTitle: "semola/cron: cron schedules in process, on the OS or once per tick",
    description:
      "Run handlers on cron schedules with semola/cron. Cron runs in process on Bun and Node, CronDistributed runs each tick on one replica through Redis, and CronOS registers a script with the OS on Bun.",
    headline: "Run work on a schedule.",
    lead: "<code>Cron</code> runs a handler in your process. <code>CronDistributed</code> runs each tick on one replica through Redis. <code>CronOS</code> hands a script to the operating system scheduler on Bun.",
    imports: ["Cron"],
    requires: "Redis, optional",
    runtimes: ["Bun", "Node"],
    highlights: [
      {
        title: "Familiar schedules",
        text: "Five-field cron expressions with names like <code>MON</code>, and aliases such as <code>@daily</code> and <code>@hourly</code>.",
      },
      {
        title: "A typed builder",
        text: "<code>cronJobBuilder()</code> composes a schedule from typed pieces: <code>number</code>, <code>range</code>, <code>step</code> and <code>list</code>.",
      },
      { title: "One replica per tick", text: "<code>CronDistributed</code> takes a Redis lock for each tick, so one replica runs each scheduled time." },
      { title: "OS-level jobs", text: "<code>CronOS</code> registers a script with the operating system on Bun. It runs independently of your process." },
      { title: "No overlapping runs", text: "A handler still running at the next boundary is not started again." },
      {
        title: "Inspect and control",
        text: "<code>next()</code> returns the next fire time. <code>stop()</code>, <code>ref()</code> and <code>unref()</code> control the timer.",
      },
    ],
    related: ["queue", "workflow", "redis"],
  },
  redis: {
    seoTitle: "semola/redis: use ioredis, node-redis or Valkey GLIDE with Semola",
    description:
      "Adapters that let ioredis, iovalkey, node-redis and standalone Valkey GLIDE drive Semola's cache, queue, pub/sub, cron and workflow modules. Bun.RedisClient works as is.",
    headline: "Bring the Redis client you already use.",
    lead: "Every Redis module takes <code>Bun.RedisClient</code> as is. Adapters let ioredis, iovalkey, node-redis and standalone Valkey GLIDE drive them too.",
    imports: ["fromIoredis"],
    requires: "Your Redis client",
    runtimes: ["Bun", "Node"],
    highlights: [
      { title: "One small contract", text: "Modules need one method, <code>send(command, args)</code>. Any client with that shape works." },
      {
        title: "Ready-made adapters",
        text: "<code>fromIoredis</code>, <code>fromNodeRedis</code> and <code>fromValkeyGlide</code> wrap the client you construct.",
      },
      { title: "No extra dependencies", text: "Adapters rely on the client's shape alone. Semola depends on none of these packages." },
      { title: "Redis or Valkey", text: "Works with Redis and Valkey servers, for cache, queue, pub/sub, cron and workflow alike." },
      { title: "Shared subscribers", text: "Several <code>PubSub</code> instances can share one subscriber connection, even on the same channel." },
    ],
    related: ["cache", "queue", "pubsub"],
  },
  cache: {
    seoTitle: "semola/cache: typed Redis cache with TTL and key prefixes",
    description:
      "Store and load typed values in Redis with semola/cache. Set a TTL per cache or per value, prefix keys, swap the serializer and turn caching off without touching call sites.",
    headline: "Typed values in Redis.",
    lead: "Set and get typed values with a TTL and a key prefix. Values are JSON by default, and one flag turns the cache off without touching call sites.",
    imports: ["Cache"],
    requires: "Redis",
    runtimes: ["Bun", "Node"],
    highlights: [
      { title: "Typed values", text: "The value type is a type parameter. <code>set()</code> only accepts it and <code>get()</code> returns it." },
      { title: "TTL your way", text: "A fixed TTL in milliseconds, or a function of the key and value, such as longer for admin sessions." },
      {
        title: "Key prefixes",
        text: 'With <code>prefix: "user"</code>, key <code>1</code> is stored as <code>user:1</code>, so many caches share one Redis cleanly.',
      },
      { title: "Soft-disable", text: "<code>enabled: false</code> turns writes into no-ops and reads into misses. Call sites stay the same." },
      { title: "Custom serialization", text: "Values are JSON by default. Pass a serializer and deserializer for binary data or anything else." },
    ],
    related: ["redis", "api", "orm"],
  },
  policy: {
    seoTitle: "semola/policy: allow and forbid rules for authorization",
    description:
      "Attribute-based authorization with semola/policy. Write allow and forbid rules over plain objects with composable conditions. Forbid always wins, and every decision can carry a reason.",
    headline: "Authorization as small rules.",
    lead: "Write allow and forbid rules over plain objects. Forbid always wins, anything unmatched is denied and every decision can carry a reason.",
    imports: ["Policy", "eq"],
    runtimes: ["Bun", "Node"],
    highlights: [
      { title: "Allow and forbid", text: "Rules grant or deny actions on an object. Forbid always wins, and no match means deny." },
      {
        title: "Composable conditions",
        text: "Combine helpers such as <code>eq</code>, <code>gt</code>, <code>has</code>, <code>hasAny</code>, <code>and</code> and <code>or</code> on each field.",
      },
      { title: "Typed by your object", text: "Conditions are keyed by the object's fields, so a misspelled field fails to compile." },
      { title: "Decisions with reasons", text: "<code>can()</code> returns whether the action is allowed, with the reason from the rule that decided it." },
      {
        title: "One rule, many actions",
        text: '<code>action</code> takes one verb or a list, such as <code>["read", "update"]</code>. Custom verbs work too.',
      },
    ],
    related: ["api", "errors", "schema"],
  },
  i18n: {
    seoTitle: "semola/i18n: typed translation keys and placeholders",
    description: "Translations with semola/i18n. Nested dictionaries, typed placeholders and keys the compiler checks, with fallback to the default locale.",
    headline: "Translations the compiler checks.",
    lead: "Nested dictionaries with typed placeholders. A key that does not exist fails to compile, and missing translations fall back to the default locale.",
    imports: ["I18n"],
    runtimes: ["Bun", "Node"],
    highlights: [
      { title: "Typed keys", text: "Keys are dot paths through the dictionary. A key that is not there fails to compile." },
      { title: "Typed placeholders", text: "Write <code>{count:number}</code> in the message and <code>translate()</code> asks for a number." },
      { title: "Fallbacks", text: "A missing translation falls back to the default locale, then to the key itself." },
      { title: "Switch at runtime", text: "<code>setLocale()</code> changes the active dictionary and <code>getLocale()</code> reports it." },
    ],
    related: ["api", "cli", "prompts"],
  },
  schema: {
    seoTitle: "semola/schema: Standard Schema validators that emit JSON Schema",
    description:
      "Runtime validation with semola/schema. Zod-like builders that implement Standard Schema, infer TypeScript types and emit JSON Schema for OpenAPI.",
    headline: "Validators that speak Standard Schema.",
    lead: "Build schemas with a small API in the style of Zod. They validate at runtime, infer TypeScript types and emit JSON Schema for OpenAPI.",
    imports: ["object", "string"],
    runtimes: ["Bun", "Node"],
    highlights: [
      {
        title: "Standard Schema",
        text: "Every schema implements Standard Schema, so it works with <code>semola/api</code>, <code>semola/cli</code> and other consumers.",
      },
      { title: "JSON Schema out", text: "<code>toJsonSchema()</code> emits draft 2020-12 JSON Schema, which feeds the OpenAPI document." },
      {
        title: "A familiar API",
        text: "<code>object</code>, <code>array</code>, <code>union</code>, <code>optional</code>, <code>refine</code> and top-level formats such as <code>email()</code> and <code>uuid()</code>.",
      },
      { title: "Types inferred", text: "<code>InferOutput</code> and <code>InferInput</code> give you the TypeScript type of any schema." },
      {
        title: "Parse or safeParse",
        text: "<code>parse</code> throws a <code>SchemaError</code>. <code>safeParse</code> returns a result with one issue per failing path.",
      },
    ],
    related: ["api", "cli", "orm"],
  },
  errors: {
    seoTitle: "semola/errors: error-first result tuples for TypeScript",
    description:
      "Turn code that throws or rejects into [error, data] tuples with semola/errors. mightThrow, mightThrowSync, ok and err, with narrowing after the error check.",
    headline: "Errors you can see in the type.",
    lead: "Turn code that throws or rejects into <code>[error, data]</code> tuples. Check the error and TypeScript narrows the data for you.",
    imports: ["mightThrow"],
    runtimes: ["Bun", "Node"],
    highlights: [
      { title: "Error-first tuples", text: "Every result is <code>[error, data]</code>. After the error check, the data is narrowed." },
      { title: "Async and sync", text: "<code>mightThrow</code> wraps a promise. <code>mightThrowSync</code> wraps a function that can throw." },
      { title: "Results of your own", text: "<code>ok()</code> and <code>err(type, message)</code> let your functions return the same tuples." },
      { title: "Switch on the type", text: "Branch on <code>error.type</code> to map each failure, for example to a 404 or a 400." },
    ],
    related: ["api", "extra", "schema"],
  },
  logging: {
    seoTitle: "semola/logging: prefixed loggers to the console or rotating files",
    description: "Logging with semola/logging. Prefixed loggers, five levels, console and file providers with rotation, and a JSON formatter.",
    headline: "Prefixed logs to the console or to files.",
    lead: "One logger fans out to one or more providers. Set a minimum level per provider, format lines as text or JSON and rotate files by size or time.",
    imports: ["Logger", "ConsoleProvider"],
    runtimes: ["Bun"],
    highlights: [
      { title: "A prefix on every line", text: "Each logger prints its prefix, so lines from <code>billing</code> and <code>api</code> stay apart." },
      {
        title: "Five levels",
        text: "<code>debug</code>, <code>info</code>, <code>warning</code>, <code>error</code> and <code>critical</code>, with a minimum level per provider.",
      },
      { title: "Fan out", text: "Pass several providers to send each entry to the console and a file at once." },
      { title: "File rotation", text: "<code>FileProvider</code> rotates files by size by default, or by time." },
      { title: "JSON lines", text: "<code>JSONFormatter</code> writes one JSON object per line for your log pipeline." },
      { title: "Extensible", text: "Extend <code>LoggerProvider</code> to send entries anywhere else." },
    ],
    related: ["otel", "api", "queue"],
  },
  otel: {
    seoTitle: "semola/otel: OTLP traces, metrics and logs without the SDK",
    description:
      "Export OpenTelemetry traces, metrics and logs over OTLP/HTTP JSON with semola/otel, without the @opentelemetry packages. W3C trace context, sampling and a clean shutdown.",
    headline: "OpenTelemetry without the SDK.",
    lead: "Export traces, metrics and logs over OTLP/HTTP as JSON. No <code>@opentelemetry/*</code> packages, one <code>Otel</code> root and a <code>shutdown()</code> at exit.",
    imports: ["Otel"],
    runtimes: ["Bun"],
    highlights: [
      { title: "Three signals", text: "Traces, metrics and logs from one <code>Otel</code> root, exported as OTLP/HTTP JSON to any receiver." },
      {
        title: "Trace context",
        text: "<code>inject</code> and <code>extract</code> carry W3C <code>traceparent</code>, <code>tracestate</code> and <code>baggage</code> across services.",
      },
      { title: "Sampling", text: "Root spans sample by <code>sampleRatio</code>. Child spans follow their parent's decision." },
      { title: "Counters and histograms", text: "Meters create counters, up-down counters and histograms that flush with the trace and log batches." },
      { title: "Soft-disable", text: "<code>enabled: false</code> makes every tracer, meter and logger a no-op, with no timers or network calls." },
      { title: "Clean shutdown", text: "<code>shutdown()</code> flushes pending batches. Exports retry on network errors and retryable statuses." },
    ],
    related: ["logging", "workflow", "api"],
  },
  cli: {
    seoTitle: "semola/cli: command-line programs with validated arguments",
    description:
      "Build command-line programs with semola/cli. Nested commands, arguments and options validated by any Standard Schema library, with typed actions.",
    headline: "Command-line tools with validated input.",
    lead: "Define commands, arguments and flags with Standard Schema validators. Actions receive typed values, and nesting a command is one more <code>command()</code> call.",
    imports: ["CLI"],
    runtimes: ["Bun"],
    highlights: [
      {
        title: "Validated input",
        text: "Arguments and options are parsed with any Standard Schema library, such as Zod, Valibot or <code>semola/schema</code>.",
      },
      { title: "Typed actions", text: "The action receives typed <code>args</code> and <code>options</code>, inferred from their schemas." },
      { title: "Nested commands", text: "Chain <code>command()</code> to build <code>app db migrate</code>." },
      { title: "Short aliases", text: "Give options aliases, such as <code>-d</code> for <code>--dryRun</code>." },
      { title: "Easy to test", text: "<code>parse()</code> reads <code>process.argv</code> by default. Pass an array to run a command in a test." },
    ],
    related: ["prompts", "schema", "logging"],
  },
  prompts: {
    seoTitle: "semola/prompts: interactive terminal prompts",
    description:
      "Ask questions in the terminal with semola/prompts: text, password, confirm, number, select and multiselect, with validation and a test runtime.",
    headline: "Ask questions in the terminal.",
    lead: "Text, password, confirm, number, select and multiselect prompts with validation. Pass a runtime to test them without a real terminal.",
    imports: ["input", "select"],
    requires: "A terminal",
    runtimes: ["Bun"],
    highlights: [
      {
        title: "Six prompts",
        text: "<code>input</code>, <code>password</code>, <code>confirm</code>, <code>number</code>, <code>select</code> and <code>multiselect</code>.",
      },
      {
        title: "Typed choices",
        text: "<code>select()</code> returns the chosen <code>value</code> with its literal type. Labels and hints only change the display.",
      },
      { title: "Validation", text: "Return an error string from <code>validate</code> and the prompt stays open until the input is right." },
      { title: "Testable", text: "Pass a <code>PromptRuntime</code> as the second argument to drive prompts without a real terminal." },
    ],
    related: ["cli", "schema", "logging"],
  },
  extra: {
    seoTitle: "semola/extra: retries with full-jitter backoff",
    description:
      "Retry any function with semola/extra. createRetry adds exponential backoff with full jitter, error and result filters, and hooks for every attempt.",
    headline: "Retries with full-jitter backoff.",
    lead: "<code>createRetry()</code> wraps any function in a retrying callable. Choose which errors and results retry, and hook into every attempt.",
    imports: ["createRetry"],
    runtimes: ["Bun"],
    highlights: [
      {
        title: "Full-jitter backoff",
        text: "Delays grow from <code>baseDelay</code> by <code>multiplier</code>, capped at <code>maxDelay</code>, with full jitter to spread retries out.",
      },
      {
        title: "Choose what retries",
        text: "<code>retryErrors</code>, <code>ignoreErrors</code> and <code>retryOnError</code> decide which failures get another try.",
      },
      { title: "Retry on results", text: "<code>retryOnResult</code> retries a value you do not accept, such as an empty response." },
      {
        title: "Hooks on every attempt",
        text: "<code>onFailedAttempt</code>, <code>beforeRetry</code> and <code>afterRetry</code> see each attempt. <code>onError</code> sees the final failure.",
      },
    ],
    related: ["errors", "queue", "api"],
  },
};

export const pageOf = (name: string) => {
  const page = MODULE_PAGES[name];
  if (!page) throw new Error(`No module page content for semola/${name}`);

  return page;
};
