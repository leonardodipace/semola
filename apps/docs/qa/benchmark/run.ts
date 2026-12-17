// Runs the whole benchmark: (optional clean builds), starts both sites on workerd via
// wrangler dev if they are not already up, measures, stops what it started, then
// summarizes and renders charts.
// Usage (from the site folder): bun qa/benchmark/run.ts [--build] [--only lighthouse,cpu,payload,server]
// It was run on Windows with the old Next.js site in apps/docs and this site in site/, before
// this site replaced the old one in apps/docs:
// to run it again, check out main from before the old site was removed (see REPORT.md).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { NEW, OLD } from "./lib.ts";

const site = join(import.meta.dir, "..", "..");
const repo = join(site, "..");
if (!existsSync(join(repo, "apps", "docs", "next.config.mjs"))) {
  console.error("benchmark: the old Next.js site in apps/docs is gone (apps/docs is now this site). Check out main from before the old site was removed to compare again (see REPORT.md).");
  process.exit(1);
}
const wrangler = join(repo, "node_modules", ".bin", "wrangler.exe");
const opennext = join(repo, "node_modules", ".bin", "opennextjs-cloudflare.exe");
const args = process.argv.slice(2);
const onlyIndex = args.indexOf("--only");
const steps = onlyIndex >= 0 ? args[onlyIndex + 1]!.split(",") : ["lighthouse", "cpu", "payload", "server"];

const step = async (cmd: string[]) => {
  console.log(`\n$ ${cmd.join(" ")}`);
  const proc = Bun.spawn(cmd, { cwd: site, stdout: "inherit", stderr: "inherit" });
  if ((await proc.exited) !== 0) throw new Error(`${cmd.join(" ")} failed`);
};

const isUp = async (origin: string) => {
  try {
    return (await fetch(origin)).ok;
  } catch {
    return false;
  }
};

const started: number[] = [];
const startServer = async (origin: string, cmd: string[], cwd: string) => {
  if (await isUp(origin)) return;
  const proc = Bun.spawn(cmd, { cwd, stdout: "ignore", stderr: "ignore" });
  started.push(proc.pid);
  for (let i = 0; i < 120 && !(await isUp(origin)); i++) await Bun.sleep(1000);
  if (!(await isUp(origin))) throw new Error(`${origin} did not come up`);
};

const stopServers = () => {
  for (const pid of started) Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"]);
};

try {
  if (args.includes("--build")) {
    await step(["bun", "qa/benchmark/build.ts", "old"]);
    await step(["bun", "qa/benchmark/build.ts", "new"]);
  }
  const port = (origin: string) => new URL(origin).port;
  // The local workerd is older than the site's compatibility date; static assets do not depend on it.
  await startServer(OLD, [opennext, "preview", "--port", port(OLD), "--ip", "127.0.0.1"], join(repo, "apps", "docs"));
  await startServer(NEW, [wrangler, "dev", "--port", port(NEW), "--ip", "127.0.0.1", "--compatibility-date", "2026-10-26"], site);
  for (const name of steps) await step(["bun", `qa/benchmark/${name}.ts`]);
} finally {
  stopServers();
}
await step(["bun", "qa/benchmark/summarize.ts"]);
await step(["bun", "qa/benchmark/charts.ts"]);
