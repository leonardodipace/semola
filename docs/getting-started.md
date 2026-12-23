---
title: Getting Started
description: Install Semola, import the modules you need and run your first route, job, workflow or query
---

## Install

Semola is one package with no runtime dependencies.

```sh
bun add semola
```

npm, pnpm and yarn work too. Each module has its own subpath, such as `semola/api` or `semola/queue`. Import the ones you use and the rest never loads.

Each quickstart below is one file that runs on its own. Copy it, run it with `bun <file>`, then change it.

## Serve an HTTP route

A route with a validated path parameter, served on port 3000 and called with a client typed from the route.

```ts twoslash title="api.ts"
import { Api, ApiClient } from "semola/api";
import { object, string } from "semola/schema";

const api = new Api();

const hello = api.defineRoute({
  path: "/hello/:name",
  method: "GET",
  request: { params: object({ name: string().min(1) }) },
  response: { 200: object({ message: string() }) },
  handler: (c) => c.json(200, { message: `Hello, ${c.req.params.name}` }),
});

const server = await api.serve(Number(process.env.PORT ?? 3000));

// The client takes its types from the route. There is no code generator.
const client = ApiClient({ router: { hello }, baseUrl: server.url.origin });
const { message } = await client.hello({ params: { name: "Ada" } });

console.log(message);
```

It prints the greeting and keeps serving, so `curl localhost:3000/hello/Ada` works too. See the [API docs](/docs/api).

## Run a background job

Enqueue a typed job and process it in the same file. Needs Redis on `localhost:6379`.

```ts twoslash title="jobs.ts"
import { Queue } from "semola/queue";

const redis = new Bun.RedisClient("redis://localhost:6379");

// Workers start with the queue. A job that throws retries with backoff.
const emails = new Queue<{ to: string }>({
  name: "signup-emails",
  redis,
  retries: 3,
  handler: async ({ to }) => {
    console.log(`Sending a welcome email to ${to}`);
  },
});

await emails.enqueue({ to: "ada@example.com" });
```

The worker prints the email line and keeps polling until you stop it. See the [Queue docs](/docs/queue).

## Run a durable workflow

Two named steps saved in Redis as they finish, so a crashed run resumes after the last one. Needs Redis on `localhost:6379`.

```ts twoslash title="workflow.ts"
import { defineWorkflow } from "semola/workflow";

const redis = new Bun.RedisClient("redis://localhost:6379");

const onboard = defineWorkflow<{ email: string }, { accountId: string }>({
  name: "onboard-user",
  redis,
  handler: async ({ input, step }) => {
    // Each step's result is saved in Redis. A resumed run skips finished steps.
    const account = await step("create-account", async () => {
      return { id: crypto.randomUUID() };
    });
    await step("send-welcome", async () => console.log(`Welcome, ${input.email}`));
    return { accountId: account.id };
  },
});

const run = await onboard.startSync({ email: "ada@example.com" });
console.log(run.status, run.result);

await onboard.stop();
redis.close();
```

`startSync()` waits for the run to finish, then the file prints its status and result. See the [Workflow docs](/docs/workflow).

## Query a database

A table defined in TypeScript, typed inserts and a filtered query on in-memory SQLite. Bun ships the driver.

```ts twoslash title="db.ts"
import { boolean, createOrm, defineTable, string, uuid } from "semola/orm";

const todos = defineTable({
  sqlName: "todos",
  columns: {
    id: uuid("id").primaryKey().default(() => crypto.randomUUID()),
    title: string("title").notNull(),
    done: boolean("done").notNull().default(() => false),
  },
});

const db = createOrm({ client: new Bun.SQL(":memory:"), tables: { todos } });

// A project creates tables with generated migrations. One statement does it here.
await db.$raw.unsafe("CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT NOT NULL, done INTEGER NOT NULL)");

await db.todos.createMany({
  data: [{ title: "Define a table" }, { title: "Run a query", done: true }],
});

const open = await db.todos.findMany({ where: { done: false } });
console.log(open);
```

It prints the one open todo. For a file database and migrations, follow the ORM quick start. See the [ORM quick start](/docs/orm#quick-start).

## On Node

Semola is optimized for Bun, and most modules also run on Node. Wrap an ioredis or node-redis client with [`semola/redis`](/docs/redis), and give the [ORM](/docs/orm) `node:sqlite` or `pg` in place of Bun's built-in clients.
