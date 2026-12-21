import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fromSite } from "./paths";
import type { TwoslashInput } from "./twoslash";

const EXAMPLES = fromSite("examples");
const REGION_MARKER = /^\s*\/\/ #(end)?region/;
const REGION_END = /^\s*\/\/ #endregion\b/;

type SampleOptions = {
  /** Remove `// @ts-expect-error` lines (used where the page shows the error itself). */
  stripExpectError?: boolean;
};

const dedent = (lines: string[]) => {
  const indents = lines.filter((line) => line.trim() !== "").map((line) => line.search(/[^ ]/));
  const min = Math.min(...indents);

  return lines.map((line) => line.slice(min));
};

const withoutMarkers = (lines: string[]) => lines.filter((line) => !REGION_MARKER.test(line));

// Keyed by the code sample() returned; null marks code read in two different contexts, which gets no hovers.
const sources = new Map<string, TwoslashInput | null>();

export const sampleSource = (code: string) => sources.get(code) ?? undefined;

const sameContext = (a: TwoslashInput, b: TwoslashInput) =>
  a.file === b.file && a.before.join("\n") === b.before.join("\n") && a.after.join("\n") === b.after.join("\n");

const register = (code: string, entry: TwoslashInput) => {
  const existing = sources.get(code);
  if (existing === undefined) {
    sources.set(code, entry);
    return;
  }

  if (existing === null) return;
  if (sameContext(existing, entry)) return;

  sources.set(code, null);
};

const splitRegion = (all: string[], file: string, region?: string) => {
  if (!region) return { body: withoutMarkers(all), before: [], after: [] };

  const start = all.findIndex((line) => line.trim() === `// #region ${region}`);
  if (start === -1) throw new Error(`Region "${region}" not found in examples/${file}`);

  // Regions never nest, so the first #endregion after the start closes it.
  const end = all.findIndex((line, index) => index > start && REGION_END.test(line));
  if (end === -1) throw new Error(`Region "${region}" in examples/${file} has no matching // #endregion`);

  return {
    body: all.slice(start + 1, end),
    before: withoutMarkers(all.slice(0, start)),
    after: withoutMarkers(all.slice(end + 1)),
  };
};

// Every code sample the site shows comes from a region of an example file that tsc and bun test check.
export const sample = (file: string, region?: string, options: SampleOptions = {}) => {
  const all = readFileSync(join(EXAMPLES, file), "utf8").replace(/\r/g, "").split("\n");
  const { body, before, after } = splitRegion(all, file, region);

  let lines = body;
  if (options.stripExpectError) lines = lines.filter((line) => !line.includes("@ts-expect-error"));

  const code = dedent(lines).join("\n").trim();
  if (code === "") throw new Error(`Sample "${region ?? ""}" in examples/${file} is empty`);

  // Samples with lines removed no longer compile as shown, so they get no hovers.
  if (!options.stripExpectError) register(code, { file, before, shown: code, after });

  return code;
};

export const raw = (path: string) => readFileSync(fromSite(path), "utf8").replace(/\r/g, "");
