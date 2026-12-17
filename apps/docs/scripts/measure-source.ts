// Counts the TypeScript source behind each module in this repository (tests
// and fixtures excluded), so the site can say how much code there is to read.
// npm ships only built files, so this reads src/lib on the checked-out branch:
// on the daily build that is main, which can be ahead of the pinned release.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const lib = join(root, "..", "..", "src", "lib");

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.ts$/.test(name) && !/\.(test|fixtures|spec)\.ts$/.test(name) ? [path] : [];
  });

const count = (files: string[]) => {
  let lines = 0;
  let code = 0;
  for (const file of files) {
    const text = readFileSync(file, "utf8").replace(/\r/g, "").split("\n");
    lines += text.length;
    code += text.filter((line) => line.trim() !== "" && !/^\s*(\/\/|\*|\/\*)/.test(line)).length;
  }
  return { files: files.length, lines, code };
};

// The modules the installed package exports, so the counts cover the same modules as the bundle sizes.
const pkg = JSON.parse(readFileSync(join(root, "node_modules", "semola", "package.json"), "utf8"));
const exported = new Set(Object.keys(pkg.exports).map((key) => key.replace(/^\.\/?/, "")));

const modules = readdirSync(lib)
  .filter((name) => statSync(join(lib, name)).isDirectory() && exported.has(name))
  .map((name) => ({ name, ...count(walk(join(lib, name))) }))
  .sort((a, b) => b.code - a.code);

if (modules.length < 10) throw new Error(`measure-source: expected the semola modules in ${lib}`);

const total = modules.reduce((sum, module) => sum + module.code, 0);
const data = {
  measuredAt: new Date().toISOString().slice(0, 10),
  method: "Non-blank, non-comment lines in src/lib/<module> for each module the package exports, excluding tests and fixtures.",
  total,
  modules,
};

await Bun.write(join(root, "src/data/source.json"), `${JSON.stringify(data, null, 2)}\n`);
console.log(`measure-source: ${total} lines across ${modules.length} modules`);
