import { readFileSync } from "node:fs";
import { createTwoslasher, type TwoslashReturn } from "twoslash";
import ts from "typescript";
import { fromSite } from "./paths";

const EXAMPLES = fromSite("examples").replace(/\\/g, "/");

// Virtual files sit on top of examples/, so a region still sees its whole file, its siblings and the installed semola.
const twoslasher = createTwoslasher({
  tsModule: ts,
  vfsRoot: EXAMPLES,
  compilerOptions: {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    moduleDetection: ts.ModuleDetectionKind.Force,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    allowImportingTsExtensions: true,
    noUncheckedIndexedAccess: true,
    types: ["bun"],
    typeRoots: [fromSite("node_modules", "@types").replace(/\\/g, "/")],
  },
});

export type TwoslashInput = {
  /** Path under `examples/`, e.g. `hero/api.ts`. */
  file: string;
  before: string[];
  shown: string;
  after: string[];
};

const cache = new Map<string, TwoslashReturn>();

// Throws if the compiler reports an error or the shown code differs from what twoslash renders.
export const runTwoslash = (input: TwoslashInput) => {
  // A sibling name resolves relative imports from the sample's folder without shadowing the real file.
  const filename = input.file.replace(/\.ts$/, ".twoslash.ts");
  const code = [`// @filename: ${filename}`, ...input.before, "// ---cut---", input.shown, "// ---cut-after---", ...input.after].join("\n");

  const cached = cache.get(code);
  if (cached) return cached;

  const result = twoslasher(code, "ts");
  // cut-after keeps the newline before the marker; the page does not show it.
  result.code = result.code.replace(/\n$/, "");
  if (result.code !== input.shown) {
    throw new Error(`twoslash output for examples/${input.file} does not match the shown sample`);
  }

  cache.set(code, result);

  return result;
};

// The error that a sample's @ts-expect-error line hides, as the compiler reports it.
export const expectedError = (file: string) => {
  const source = readFileSync(fromSite("examples", file), "utf8").replace(/\r/g, "");
  const lines = source.split("\n").filter((line) => !line.includes("@ts-expect-error"));
  const code = [`// @filename: ${file.replace(/\.ts$/, ".twoslash.ts")}`, ...lines].join("\n");

  const { errors } = twoslasher(code, "ts", { handbookOptions: { noErrorValidation: true } });
  const [error] = errors;
  if (!error || errors.length > 1) {
    throw new Error(`examples/${file} should have exactly one error without its @ts-expect-error line, found ${errors.length}`);
  }

  // Each level of the message chain is indented two more spaces.
  const [message = "", ...reasons] = error.text.split("\n");

  return {
    code: error.code,
    message,
    reasons: reasons.map((text) => ({ depth: text.search(/\S/) / 2, text: text.trim() })),
  };
};
