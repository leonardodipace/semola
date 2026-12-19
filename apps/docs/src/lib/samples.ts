import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fromSite } from "./paths";
import type { TwoslashInput } from "./twoslash";

const EXAMPLES = fromSite("examples");

type SampleOptions = {
  /** Remove `// @ts-expect-error` lines (used where the page shows the error itself). */
  stripExpectError?: boolean;
};

const dedent = (lines: string[]) => {
  const indents = lines.filter((line) => line.trim() !== "").map((line) => line.match(/^ */)![0].length);
  const min = Math.min(...indents);
  return lines.map((line) => line.slice(min));
};

const isRegionMarker = (line: string) => /^\s*\/\/ #(end)?region/.test(line);

/**
 * Where each sample came from, keyed by the code `sample()` returned.
 * `highlight()` looks a sample up here to compile it inside its file and
 * add type hovers.
 */
const sources = new Map<string, TwoslashInput | null>();

/** `undefined` when unknown or registered from two places with different context: no hovers then. */
export const sampleSource = (code: string) => sources.get(code) ?? undefined;

const sameContext = (a: TwoslashInput, b: TwoslashInput) =>
  a.file === b.file && a.before.join("\n") === b.before.join("\n") && a.after.join("\n") === b.after.join("\n");

/**
 * Reads a region of a compiled, tested example file. Every code sample the
 * site authors goes through here, so a sample cannot exist without a file
 * that `tsc` and `bun test` have checked.
 */
export const sample = (file: string, region?: string, options: SampleOptions = {}) => {
  const source = readFileSync(join(EXAMPLES, file), "utf8").replace(/\r/g, "");
  const all = source.split("\n");
  let lines = all;
  let before: string[] = [];
  let after: string[] = [];

  if (region) {
    const start = all.findIndex((line) => line.trim() === `// #region ${region}`);
    // The matching #endregion, skipping any regions nested inside this one.
    let depth = 0;
    const end = all.findIndex((line, index) => {
      if (index <= start) return false;
      if (/^\s*\/\/ #region\b/.test(line)) depth++;
      if (line.trim() === "// #endregion") {
        if (depth === 0) return true;
        depth--;
      }
      return false;
    });
    if (start === -1 || end === -1) {
      throw new Error(`Region "${region}" not found in examples/${file}`);
    }
    lines = all.slice(start + 1, end);
    before = all.slice(0, start).filter((line) => !isRegionMarker(line));
    after = all.slice(end + 1).filter((line) => !isRegionMarker(line));
  }

  lines = lines.filter((line) => !isRegionMarker(line));

  if (options.stripExpectError) {
    lines = lines.filter((line) => !line.includes("@ts-expect-error"));
  }

  const code = dedent(lines).join("\n").trim();
  if (code === "") throw new Error(`Sample ${region ? `"${region}" in ` : ""}examples/${file} is empty`);

  // Samples with lines removed no longer compile as shown, so they get no hovers.
  if (!options.stripExpectError) {
    const entry: TwoslashInput = { file, before, shown: code, after };
    const existing = sources.get(code);
    // null marks code seen in two different contexts; it renders without hovers.
    if (existing === undefined) sources.set(code, entry);
    else if (existing !== null && !sameContext(existing, entry)) sources.set(code, null);
  }

  return code;
};

export const raw = (path: string) => readFileSync(fromSite(path), "utf8").replace(/\r/g, "");
