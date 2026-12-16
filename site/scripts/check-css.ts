// Fails when the built CSS has a -webkit- declaration whose unprefixed twin is
// missing from the same rule. The minifier once folded `backdrop-filter` and
// `-webkit-backdrop-filter` into the prefixed form alone, which Chromium ignores,
// so the nav lost its blur without any error.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Prefixed properties with no standard twin that browsers apply.
const PREFIX_ONLY = new Set(["font-smoothing", "text-size-adjust", "tap-highlight-color", "appearance", "line-clamp", "box-orient", "user-select"]);

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.(html|css)$/.test(entry.name) ? [path] : [];
  });

const problems: string[] = [];
for (const file of files(join(import.meta.dir, "..", "dist"))) {
  const text = readFileSync(file, "utf8");
  const css = file.endsWith(".css") ? [text] : [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]!);
  for (const sheet of css) {
    for (const [, selector, body] of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      for (const [, prop] of body!.matchAll(/(?:^|;)\s*-webkit-([a-z-]+)\s*:/g)) {
        if (PREFIX_ONLY.has(prop!)) continue;
        if (!new RegExp(`(?:^|;)\\s*${prop}\\s*:`).test(body!)) problems.push(`${file}: ${selector!.trim().slice(0, 60)} has -webkit-${prop} without ${prop}`);
      }
    }
  }
}

const unique = [...new Set(problems)];
if (unique.length > 0) {
  console.error(`check-css: ${unique.length} prefixed declarations with no standard twin`);
  for (const problem of unique.slice(0, 20)) console.error(`  ${problem}`);
  process.exit(1);
}
console.log("check-css: every -webkit- declaration has its standard twin");
