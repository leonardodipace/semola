// Runs the site's samples for real and records their terminal output in
// src/data/transcripts.json. Needs Redis at REDIS_URL (default localhost:6379).
import { join } from "node:path";
import { mightThrowSync } from "semola/errors";
import { recorded } from "./lib/recorded.ts";

const root = join(import.meta.dir, "..");
const outFile = join(root, "src/data/transcripts.json");
const bun = process.execPath;

type Line = { prompt?: string; text: string };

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

const tests = (dir: string, label: string) => {
  const { output } = run([bun, "test", dir]);
  return [{ prompt: "$", text: `bun test ${label}` }, ...trimBlank(lines(output.replace(/^examples[\\/][a-z]+[\\/]/gm, "")))];
};

const crash = async () => {
  const executionId = `order-${Date.now()}`;
  const runs = () => {
    const first = run([bun, "examples/crash/fulfil.ts"], { CRASH: "1", EXECUTION_ID: executionId }, true);
    if (first.exitCode !== 1) throw new Error(`CRASH=1 run exited ${first.exitCode}, expected 1\n${first.output}`);
    return { first, second: run([bun, "examples/crash/fulfil.ts"], { EXECUTION_ID: executionId }) };
  };
  const [error, result] = mightThrowSync(runs);
  // Remove what the sample's workflow (fulfil-order) left in Redis, from this run or any earlier one, even when a run failed.
  const redis = new Bun.RedisClient(process.env.REDIS_URL ?? "redis://localhost:6379");
  const keys = await redis.send("KEYS", ["workflow:fulfil-order*"]);
  if (Array.isArray(keys) && keys.length > 0) await redis.send("DEL", keys as string[]);
  redis.close();
  if (error) throw error;
  const { first, second } = result;
  return {
    first: [{ prompt: "$", text: "CRASH=1 bun fulfil.ts" }, ...trimBlank(lines(first.output)), { text: `exit code ${first.exitCode}` }],
    second: [{ prompt: "$", text: "bun fulfil.ts" }, ...trimBlank(lines(second.output))],
  };
};

const transcripts = {
  ...recorded(),
  bun: Bun.version,
  heroTest: tests("examples/hero", "api.test.ts"),
  crash: await crash(),
};

await Bun.write(outFile, `${JSON.stringify(transcripts, null, 2)}\n`);
console.log(`Wrote ${outFile}`);
