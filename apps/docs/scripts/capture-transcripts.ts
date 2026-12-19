// Runs the site's samples for real and records their terminal output in
// src/data/transcripts.json. Needs Redis at REDIS_URL (default localhost:6379).
//
//   bun scripts/capture-transcripts.ts          write fresh transcripts
//   bun scripts/capture-transcripts.ts --check  fail if output drifted from the committed file
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const outFile = join(root, "src/data/transcripts.json");
const check = process.argv.includes("--check");
const bun = process.execPath;

type Line = { prompt?: string; text: string; at?: number };

// Bun hides passing tests when it detects an AI agent, and wraps output in
// ::group:: markers on GitHub Actions; the site shows what a person sees locally.
const hidden = ["CLAUDECODE", "AI_AGENT", "CLAUDE_CODE_ENTRYPOINT", "GITHUB_ACTIONS"];
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !hidden.includes(key)));

const run = (cmd: string[], env: Record<string, string> = {}, allowFail = false) => {
  const proc = Bun.spawnSync(cmd, { cwd: root, env: { ...baseEnv, NO_COLOR: "1", FORCE_COLOR: "0", ...env } });
  const output = `${proc.stdout.toString()}${proc.stderr.toString()}`.replace(/\r/g, "");
  if (proc.exitCode !== 0 && !allowFail) {
    throw new Error(`${cmd.join(" ")} exited ${proc.exitCode}\n${output}`);
  }
  return { output, exitCode: proc.exitCode };
};

const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line, index, all) => line !== "" || (index > 0 && all[index - 1] !== ""))
    .filter((line) => !line.startsWith("bun test v"))
    .map((line) => ({ text: line }));

const trimBlank = (list: Line[]) => {
  while (list.length && list[0]!.text === "") list.shift();
  while (list.length && list[list.length - 1]!.text === "") list.pop();
  return list;
};

// Quickstart: serve, curl, client
const quickstart = async () => {
  // Port 0 lets the OS pick a free port; the server prints the one it got.
  const server = Bun.spawn([bun, "examples/quickstart/server.ts"], {
    cwd: root,
    env: { ...process.env, PORT: "0" },
    stdout: "pipe",
  });
  try {
    const reader = server.stdout.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    while (!buffered.includes("\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
    }
    const printed = buffered.split("\n")[0]!.trim();
    const port = printed.match(/:(\d+)\/?$/)?.[1];
    if (!port) throw new Error(`quickstart server printed no port: ${printed}`);
    const listening = printed.replace(`:${port}`, ":3000");

    const curl = await fetch(`http://localhost:${port}/hello/Ada`);
    const body = await curl.text();
    // The client file runs unchanged; the preload points its localhost:3000 at this server.
    const client = run([bun, "--preload", "./scripts/port-shim.ts", "examples/quickstart/client.ts"], { SHIM_PORT: port });

    return {
      serve: [{ prompt: "$", text: "bun server.ts" }, { text: listening }],
      curl: [
        { prompt: "$", text: "curl localhost:3000/hello/Ada" },
        { text: body },
      ],
      client: [{ prompt: "$", text: "bun client.ts" }, ...trimBlank(lines(client.output))],
    };
  } finally {
    // Also on a failure, so a check that throws does not leave the server running.
    server.kill();
  }
};

const tests = (dir: string, label: string) => {
  const { output } = run([bun, "test", dir]);
  return [{ prompt: "$", text: `bun test ${label}` }, ...trimBlank(lines(output.replace(/\\/g, "/").replace(/^examples\/[a-z]+\//gm, "")))];
};

// Runs a command and stamps each output line with the milliseconds since `origin`,
// so the workflow trace on the site draws measured times rather than invented ones.
const timed = async (cmd: string[], env: Record<string, string>, origin: number) => {
  const started = performance.now() - origin;
  const proc = Bun.spawn(cmd, { cwd: root, env: { ...baseEnv, NO_COLOR: "1", FORCE_COLOR: "0", ...env }, stdout: "pipe", stderr: "pipe" });
  const stamped: Line[] = [];
  const decoder = new TextDecoder();
  let buffered = "";
  const reader = proc.stdout.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffered += decoder.decode(value, { stream: true });
    const parts = buffered.split("\n");
    buffered = parts.pop() ?? "";
    const at = Math.round((performance.now() - origin) * 10) / 10;
    for (const text of parts) if (text.trim() !== "") stamped.push({ text: text.replace(/\s+$/, ""), at });
  }
  const exitCode = await proc.exited;
  const ended = Math.round((performance.now() - origin) * 10) / 10;
  return { lines: stamped, exitCode, started: Math.round(started * 10) / 10, ended };
};

const crash = async () => {
  const executionId = `order-${Date.now()}`;
  const origin = performance.now();
  const first = await timed([bun, "examples/crash/fulfil.ts"], { CRASH: "1", EXECUTION_ID: executionId }, origin);
  const second = await timed([bun, "examples/crash/fulfil.ts"], { EXECUTION_ID: executionId }, origin);
  if (second.exitCode !== 0) throw new Error(`fulfil.ts exited ${second.exitCode}`);
  return {
    first: [{ prompt: "$", text: "CRASH=1 bun fulfil.ts", at: first.started }, ...first.lines, { text: `exit code ${first.exitCode}`, at: first.ended }],
    second: [{ prompt: "$", text: "bun fulfil.ts", at: second.started }, ...second.lines, { text: "exit code 0", at: second.ended }],
  };
};

const node = () => {
  // Some Node versions warn that node:sqlite is experimental; that is not the sample's output.
  const { output } = run(["node", "examples/node/runtimes.ts"], { NODE_NO_WARNINGS: "1" });
  return [{ prompt: "$", text: "node runtimes.ts" }, ...trimBlank(lines(output))];
};

const transcripts = {
  capturedAt: new Date().toISOString().slice(0, 10),
  bun: Bun.version,
  quickstart: await quickstart(),
  quickstartTest: tests("examples/quickstart", "api.test.ts"),
  heroTest: tests("examples/hero", "api.test.ts"),
  crash: await crash(),
  node: node(),
};

// Values that change on every run: pids, timings, dates, versions of the runner.
const normalize = (value: unknown) =>
  JSON.stringify(value)
    .replace(/pid \d+/g, "pid N")
    .replace(/,"at":[\d.]+/g, "")
    .replace(/\[\d+(\.\d+)?m?s\]/g, "[T]")
    .replace(/node \d+\.\d+\.\d+/g, "node X")
    .replace(/"capturedAt":"[^"]+"/, "")
    .replace(/"bun":"[^"]+"/, "");

if (check) {
  const committed = await Bun.file(outFile).json();
  if (normalize(committed) !== normalize(transcripts)) {
    console.error("Transcripts drifted from src/data/transcripts.json. Re-run without --check and review the diff.");
    console.error(normalize(transcripts));
    process.exit(1);
  }
  console.log("Transcripts match.");
} else {
  await Bun.write(outFile, `${JSON.stringify(transcripts, null, 2)}\n`);
  console.log(`Wrote ${outFile}`);
}
