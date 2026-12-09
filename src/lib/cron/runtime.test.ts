import { expect, test } from "bun:test";
import { join } from "node:path";

// Runs in a child process: the test runner fails any test that leaves an
// unhandled rejection, and only a real process can show whether it exits.
const CHECK_SCRIPT = `
import { Cron } from ${JSON.stringify(join(import.meta.dir, "index.ts"))};

// Tick every millisecond and move the clock a second per read, so minute
// boundaries pass within milliseconds of real time.
const realSetInterval = setInterval;
globalThis.setInterval = (callback) => realSetInterval(callback, 1);
let now = Date.UTC(2026, 0, 1, 0, 0, 30);
Date.now = () => (now += 1000);

const errors = [];
process.on("unhandledRejection", (error) => errors.push(String(error)));

// An unref'd job must not keep the process alive once the first job stops,
// also when unref() comes before run() and survives a restart.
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

test("should fire, surface any handler rejection and let the process exit after unref", async () => {
  const proc = Bun.spawn([process.execPath, "-e", CHECK_SCRIPT], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 5_000,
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
});
