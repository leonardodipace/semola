// Bundles each semola entry point on its own (whole namespace, minified, Bun
// target) and records raw and gzip bytes. Output: src/data/bundles.json
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const pkg = await Bun.file(new URL("../node_modules/semola/package.json", import.meta.url)).json();
// The module subpaths, the same list src/lib/site.ts checks: not "." or "./package.json".
const entries = Object.keys(pkg.exports)
  .filter((key: string) => key.startsWith("./") && key !== "./package.json")
  .map((key: string) => key.slice(2));

const dir = mkdtempSync(join(import.meta.dir, "..", ".bundles-"));
const modules = [];

try {
  for (const name of entries) {
    const entry = join(dir, `${name}.ts`);
    writeFileSync(entry, `import * as m from "semola/${name}";\nconsole.log(m);\n`);
    const result = await Bun.build({
      entrypoints: [entry],
      minify: true,
      target: "bun",
      root: dir,
    });
    if (!result.success) throw new Error(`bundle failed for semola/${name}: ${result.logs.join("\n")}`);
    const code = new Uint8Array(await result.outputs[0]!.arrayBuffer());
    modules.push({ name: `semola/${name}`, bytes: code.byteLength, gzipBytes: gzipSync(code, { level: 9 }).byteLength });
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
modules.sort((a, b) => a.gzipBytes - b.gzipBytes);

const out = {
  measuredAt: new Date().toISOString().slice(0, 10),
  version: pkg.version,
  bun: Bun.version,
  method:
    "Each entry point is bundled alone with Bun.build (import * as m, minify, target bun), then gzipped at level 9. Importing the whole namespace is the worst case; named imports tree-shake further.",
  modules,
};

await Bun.write(new URL("../src/data/bundles.json", import.meta.url), `${JSON.stringify(out, null, 2)}\n`);
for (const m of modules) console.log(m.name.padEnd(18), (m.gzipBytes / 1024).toFixed(1), "KB gz", (m.bytes / 1024).toFixed(1), "KB");
