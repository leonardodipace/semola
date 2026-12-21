// Installs each package into an empty folder with npm (production deps only,
// no install scripts) and records how many packages land in node_modules and
// how many bytes they take. Output: src/data/footprint.json
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recorded } from "./lib/recorded.ts";

const STACKS = [
  { id: "semola", label: "semola", packages: ["semola"] },
  // On Node there is no built-in Redis client or Postgres driver, so a Node
  // project brings its own. ioredis and pg are the ones the samples use.
  { id: "semola-node", label: "semola on Node", packages: ["semola", "ioredis", "pg"] },
  {
    id: "assembled",
    label: "Hono stack",
    packages: ["hono", "@hono/zod-openapi", "zod", "bullmq", "drizzle-orm", "inngest"],
  },
  {
    id: "assembled-no-workflow",
    label: "Hono stack without a workflow engine",
    packages: ["hono", "@hono/zod-openapi", "zod", "bullmq", "drizzle-orm"],
  },
];

const dirSize = (path: string): number => {
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const full = join(path, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) total += dirSize(full);
    else total += statSync(full).size;
  }
  return total;
};

const install = async (packages: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), "footprint-"));
  try {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "m", private: true }));
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const run = Bun.spawnSync(
      // semola is installed at the version the site pins, the one the rest of the site describes.
      [
        npm,
        "install",
        "--omit=dev",
        "--no-audit",
        "--no-fund",
        "--ignore-scripts",
        ...packages.map((name) => (name === "semola" ? `semola@${recorded().semola}` : name)),
      ],
      { cwd: dir, stdout: "ignore", stderr: "pipe" },
    );
    if (run.exitCode !== 0) throw new Error(`npm install failed: ${run.stderr.toString()}`);
    const lock = await Bun.file(join(dir, "package-lock.json")).json();
    const installed = Object.keys(lock.packages).filter((key: string) => key.startsWith("node_modules/"));
    const versions: Record<string, string> = {};
    for (const name of packages) versions[name] = lock.packages[`node_modules/${name}`].version;
    return { packageCount: installed.length, bytes: dirSize(join(dir, "node_modules")), versions };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const results = [];
for (const stack of STACKS) {
  const total = await install(stack.packages);
  const breakdown = [];
  for (const name of stack.id === "assembled" ? stack.packages : []) {
    const single = await install([name]);
    breakdown.push({ name, version: total.versions[name], packageCount: single.packageCount, bytes: single.bytes });
  }
  results.push({ ...stack, packageCount: total.packageCount, bytes: total.bytes, breakdown });
  console.log(stack.label, total.packageCount, "packages", (total.bytes / 1e6).toFixed(1), "MB");
}

const out = {
  ...recorded(),
  method:
    "npm install --omit=dev --ignore-scripts into an empty folder, then count every entry under node_modules in package-lock.json and sum file sizes on disk. Each package is also installed alone for the breakdown.",
  npm: Bun.spawnSync([process.platform === "win32" ? "npm.cmd" : "npm", "--version"])
    .stdout.toString()
    .trim(),
  stacks: results,
};

await Bun.write(new URL("../src/data/footprint.json", import.meta.url), `${JSON.stringify(out, null, 2)}\n`);
