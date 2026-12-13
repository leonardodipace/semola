import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A child process is needed: the runner fails tests that leave unhandled rejections.
const createCheckScript = (modulePath: string) => `
import { Cron } from ${JSON.stringify(modulePath)};

// Tick every millisecond and move the clock a second per read so minutes pass instantly.
const realSetInterval = setInterval;
globalThis.setInterval = (callback) => realSetInterval(callback, 1);
let now = Date.UTC(2026, 0, 1, 0, 0, 30);
Date.now = () => (now += 1000);

const errors = [];
process.on("unhandledRejection", (error) => errors.push(String(error)));

// An unref'd job must not keep the process alive, even when unref() precedes run() and a restart.
const idle = new Cron({ name: "idle", schedule: "@yearly", handler: () => {} });
idle.unref();
idle.run();
idle.stop();
idle.run();

let calls = 0;
const job = new Cron({
  name: "fire",
  schedule: "* * * * *",
  handler: () => {
    calls++;
    if (calls === 1) throw new Error("boom");
    if (calls === 2) return Promise.reject();

    job.stop();
    console.log(JSON.stringify({ calls, errors }));
  },
});

job.run();
`;

const node = Bun.which("node");

let dir = "";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "semola-cron-"));

  writeFileSync(
    join(dir, "bun-check.mjs"),
    createCheckScript(join(import.meta.dir, "index.ts")),
  );

  if (!node) return;

  // The package ships a Node build, so check the bundled output under real Node.
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, "index.ts")],
    outdir: dir,
    target: "node",
  });

  if (!build.success) throw new AggregateError(build.logs, "Build failed");

  writeFileSync(join(dir, "node-check.mjs"), createCheckScript("./index.js"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const runCheck = async (runtime: string, script: string) => {
  const proc = Bun.spawn([runtime, script], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 3_000,
  });
  const [stdout, stderr, code] = await Promise.all([
    proc.stdout.text(),
    proc.stderr.text(),
    proc.exited,
  ]);

  expect(stderr).toBe("");
  expect(code).toBe(0);
  expect(JSON.parse(stdout)).toEqual({
    calls: 3,
    errors: ["Error: boom", "undefined"],
  });
};

test("should fire, surface any handler rejection and let Bun exit after unref", async () => {
  await runCheck(process.execPath, "bun-check.mjs");
}, 10_000);

test.skipIf(!node)(
  "should fire, surface any handler rejection and let Node exit after unref",
  async () => {
    await runCheck(node ?? "", "node-check.mjs");
  },
  10_000,
);
