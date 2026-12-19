// Each quickstart is a whole file under examples/start, run by examples/start/start.test.ts.
export const STARTERS = [
  {
    id: "api",
    label: "HTTP route",
    modules: "api + schema",
    file: "api.ts",
    region: "api",
    lead: "A route with a validated path parameter, served on port 3000 and called with a client typed from the route.",
    run: "It prints the greeting and keeps serving, so <code>curl localhost:3000/hello/Ada</code> works too.",
    docs: { href: "/docs/api", text: "API docs" },
  },
  {
    id: "queue",
    label: "Background job",
    modules: "queue",
    file: "jobs.ts",
    region: "jobs",
    lead: "Enqueue a typed job and process it in the same file. Needs Redis on <code>localhost:6379</code>.",
    run: "The worker prints the email line and keeps polling until you stop it.",
    docs: { href: "/docs/queue", text: "Queue docs" },
  },
  {
    id: "workflow",
    label: "Durable workflow",
    modules: "workflow",
    file: "workflow.ts",
    region: "workflow",
    lead: "Two named steps saved in Redis as they finish, so a crashed run resumes after the last one. Needs Redis on <code>localhost:6379</code>.",
    run: "<code>startSync()</code> waits for the run to finish, then the file prints its status and result.",
    docs: { href: "/docs/workflow", text: "Workflow docs" },
  },
  {
    id: "orm",
    label: "Database",
    modules: "orm",
    file: "db.ts",
    region: "db",
    lead: "A table defined in TypeScript, typed inserts and a filtered query on in-memory SQLite. Bun ships the driver.",
    run: "It prints the one open todo. For a file database and migrations, follow the ORM quick start.",
    docs: { href: "/docs/orm#quick-start", text: "ORM quick start" },
  },
];

