// Clean production build of one site, timed, plus output size and dependency counts.
// Usage: bun qa/benchmark/build.ts old|new   (from the site folder). Appends to qa/benchmark/raw/build.json.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const site = join(import.meta.dir, "..", "..");
const repo = join(site, "..");
const docs = join(repo, "apps", "docs");
// Written when the old Next.js site lived in apps/docs and this one in site/ (see run.ts).
const rawDir = join(import.meta.dir, "raw");
const which = process.argv[2];

const dirSize = (dir: string): { bytes: number; files: number } => {
  let bytes = 0;
  let files = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = dirSize(path);
      bytes += inner.bytes;
      files += inner.files;
    } else {
      bytes += statSync(path).size;
      files += 1;
    }
  }
  return { bytes, files };
};

const run = async (cmd: string[], cwd: string) => {
  const proc = Bun.spawn(cmd, { cwd, stdout: "inherit", stderr: "inherit", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", ASTRO_TELEMETRY_DISABLED: "1" } });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`${cmd.join(" ")} exited ${code}`);
};

// Counts direct production dependencies, and the transitive closure from the bun.lock
// (dependencies + required peers; optional and platform-specific packages excluded).
const lockClosure = (lockPath: string, workspaceKey: string) => {
  const text = readFileSync(lockPath, "utf8").replace(/,(\s*[}\]])/g, "$1");
  const lock = JSON.parse(text);
  const direct = Object.keys(lock.workspaces[workspaceKey].dependencies ?? {});
  const packages = lock.packages as Record<string, [string, string, Record<string, any>?, string?]>;
  const resolveKey = (from: string, name: string) => {
    const parts = from ? from.split("/") : [];
    for (let i = parts.length; i >= 0; i--) {
      const prefix = parts.slice(0, i).join("/");
      const key = prefix ? `${prefix}/${name}` : name;
      if (packages[key]) return key;
    }
    return null;
  };
  const seen = new Set<string>();
  const stack = direct.map((name) => resolveKey("", name)).filter((key): key is string => key !== null);
  while (stack.length) {
    const key = stack.pop()!;
    const entry = packages[key];
    const id = entry[0];
    if (seen.has(id)) continue;
    seen.add(id);
    const meta = entry[2] ?? {};
    const optionalPeers = new Set<string>(meta.optionalPeers ?? []);
    const names = [...Object.keys(meta.dependencies ?? {}), ...Object.keys(meta.peerDependencies ?? {}).filter((name) => !optionalPeers.has(name))];
    for (const name of names) {
      const next = resolveKey(key, name);
      if (next) stack.push(next);
    }
  }
  return { direct: direct.length, directNames: direct, transitive: seen.size };
};

const builds: Record<string, () => Promise<Record<string, unknown>>> = {
  old: async () => {
    for (const dir of [".next", ".open-next", ".source", ".wrangler"]) rmSync(join(docs, dir), { recursive: true, force: true });
    // Root workspace installed with `bun install --linker hoisted`: OpenNext cannot copy
    // bun's isolated (junction) node_modules on Windows.
    const bin = join(repo, "node_modules", ".bin");
    const start = performance.now();
    await run([join(bin, "fumadocs-mdx.exe")], docs);
    await run([join(bin, "opennextjs-cloudflare.exe"), "build"], docs);
    const seconds = (performance.now() - start) / 1000;
    const out = join(docs, ".open-next");
    const assets = dirSize(join(out, "assets"));
    const total = dirSize(out);
    // What Cloudflare would receive as the Worker script (bundled worker + wasm + font modules).
    const dry = Bun.spawnSync([join(bin, "wrangler.exe"), "deploy", "--dry-run", "--outdir", join(out, "..", ".wrangler", "dry-run")], { cwd: docs, stdout: "pipe", stderr: "pipe" });
    const upload = /Total Upload: ([\d.]+) KiB \/ gzip: ([\d.]+) KiB/.exec(dry.stdout.toString() + dry.stderr.toString());
    const workerUpload = upload ? { bytes: Number(upload[1]) * 1024, gzipBytes: Number(upload[2]) * 1024 } : null;
    return {
      workerUpload,
      command: "fumadocs-mdx && opennextjs-cloudflare build (runs next build)",
      seconds,
      output: { dir: "apps/docs/.open-next", bytes: total.bytes, files: total.files, staticAssetsBytes: assets.bytes, staticAssetsFiles: assets.files, serverBytes: total.bytes - assets.bytes },
      deps: lockClosure(join(repo, "bun.lock"), "apps/docs"),
    };
  },
  new: async () => {
    for (const dir of ["dist", ".astro", join("node_modules", ".astro")]) rmSync(join(site, dir), { recursive: true, force: true });
    const astro = join(site, "node_modules", ".bin", "astro.exe");
    const start = performance.now();
    await run(["bun", "scripts/clear-content-cache.ts"], site);
    await run([astro, "build"], site);
    await run(["bun", "scripts/postbuild.ts"], site);
    const seconds = (performance.now() - start) / 1000;
    const total = dirSize(join(site, "dist"));
    return {
      command: "bun scripts/clear-content-cache.ts && astro build && bun scripts/postbuild.ts",
      seconds,
      output: { dir: "site/dist", bytes: total.bytes, files: total.files, staticAssetsBytes: total.bytes, staticAssetsFiles: total.files, serverBytes: 0 },
      deps: lockClosure(join(site, "bun.lock"), ""),
    };
  },
};

if (!builds[which!]) throw new Error("usage: bun qa/benchmark/build.ts old|new");
const result = { site: which, at: new Date().toISOString(), ...(await builds[which!]!()) };
console.log(JSON.stringify(result, null, 2));
mkdirSync(rawDir, { recursive: true });
const file = join(rawDir, "build.json");
const all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
all[which!] = result;
writeFileSync(file, JSON.stringify(all));
