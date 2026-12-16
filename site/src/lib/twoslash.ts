import { join } from "node:path";
import { createTwoslasher, type TwoslashReturn } from "twoslash";
import ts from "typescript";

const EXAMPLES = join(process.cwd(), "examples").replace(/\\/g, "/");

/**
 * One compiler for every sample. The virtual files sit on top of the real
 * `examples/` folder, so a region still sees the rest of its file, its
 * sibling files (`./db.js`) and the installed `semola` package.
 */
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
    typeRoots: [join(process.cwd(), "node_modules/@types").replace(/\\/g, "/")],
  },
});

export type TwoslashInput = {
  /** Path under `examples/`, e.g. `hero/api.ts`. */
  file: string;
  /** Lines of the file before the shown region. */
  before: string[];
  /** The shown code, exactly as the page prints it. */
  shown: string;
  /** Lines of the file after the shown region. */
  after: string[];
};

/**
 * Compiles a sample in the context of its whole file and returns hover
 * data for the shown part only. Throws if the compiler reports an error or
 * if the shown code differs from what twoslash would render.
 */
export const runTwoslash = (input: TwoslashInput): TwoslashReturn => {
  // A sibling name, so relative imports resolve from the sample's folder
  // without shadowing the real file other samples import.
  const parts = [`// @filename: ${input.file.replace(/\.ts$/, ".twoslash.ts")}`];
  parts.push(...input.before, "// ---cut---", input.shown);
  parts.push("// ---cut-after---", ...input.after);

  const key = parts.join("\n");
  const cached = cache.get(key);
  if (cached) return cached;

  const result = twoslasher(key, "ts");
  // cut-after keeps the newline before the marker; the page does not show it.
  result.code = result.code.replace(/\n$/, "");
  if (result.code !== input.shown) {
    throw new Error(`twoslash output for examples/${input.file} does not match the shown sample`);
  }
  cache.set(key, result);
  return result;
};

const cache = new Map<string, TwoslashReturn>();
