// Shared config and helpers for the old-vs-new site benchmark.
import { cpus } from "node:os";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const OLD = process.env.OLD_ORIGIN ?? "http://127.0.0.1:8771";
export const NEW = process.env.NEW_ORIGIN ?? "http://127.0.0.1:8772";
export const SITES = { old: OLD, new: NEW } as const;
export type Site = keyof typeof SITES;

// Comparable page pairs. Both sites happen to use the same paths.
export const PAGES = [
  { id: "home", label: "Home", old: "/", new: "/" },
  { id: "docs", label: "Docs landing", old: "/docs", new: "/docs" },
  { id: "api", label: "API reference (long)", old: "/docs/api", new: "/docs/api" },
  { id: "start", label: "Getting started", old: "/docs/getting-started", new: "/docs/getting-started" },
] as const;
export type PageId = (typeof PAGES)[number]["id"];

export const RAW = join(import.meta.dir, "raw");

export const median = (values: number[]) => {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return Number.NaN;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
};

export const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return Number.NaN;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
};

const idle = () => cpus().reduce((sum, cpu) => sum + cpu.times.idle, 0);
const total = () => cpus().reduce((sum, cpu) => sum + Object.values(cpu.times).reduce((a, b) => a + b, 0), 0);

// Machine-wide CPU busy share over a span, to show how loaded the box was during a run.
export const cpuMeter = () => {
  const [i0, t0] = [idle(), total()];
  return () => {
    const dt = total() - t0;
    if (dt <= 0) return 0;
    return 1 - (idle() - i0) / dt;
  };
};

const PROBE = `$n = (Get-CimInstance Win32_Process -Filter "Name='bun.exe'" | Where-Object { $_.CommandLine -match 'tools/run.ts|bun test|busy.js|bun.exe test' } | Measure-Object).Count; $l = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; "$n $l"`;

// Same test as qa/wip/when-quiet.sh: other sessions' test runners and the CPU load.
export const probeMachine = async () => {
  const proc = Bun.spawn(["powershell", "-NoProfile", "-Command", PROBE], { stdout: "pipe", stderr: "ignore" });
  const text = (await new Response(proc.stdout).text()).trim();
  const [runners, load] = text.split(/\s+/).map(Number);
  return { foreignRunners: runners ?? 0, load: load ?? 0 };
};

// Waits until no foreign runner is seen and CPU < 25% for 30 s (polled every 10 s, max 50 min).
export const waitForQuiet = async (label = "") => {
  if (process.env.SKIP_QUIET) return 0;
  const start = Date.now();
  let quiet = 0;
  while (Date.now() - start < 3_000_000) {
    const { foreignRunners, load } = await probeMachine();
    if (foreignRunners === 0 && load < 25) quiet += 10;
    else quiet = 0;
    if (quiet >= 30) break;
    await Bun.sleep(10_000);
  }
  const waited = Math.round((Date.now() - start) / 1000);
  console.log(`[quiet] ${label} waited ${waited}s`);
  return waited;
};

export const readRaw = (name: string) => {
  const file = join(RAW, `${name}.json`);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8"));
};

export const writeRaw = (name: string, data: unknown) => {
  mkdirSync(RAW, { recursive: true });
  writeFileSync(join(RAW, `${name}.json`), JSON.stringify(data, null, 2));
};

// Alternates which site goes first each round so neither always runs on a warmer machine.
export const siteOrder = (round: number): Site[] => {
  if (round % 2 === 0) return ["old", "new"];
  return ["new", "old"];
};
