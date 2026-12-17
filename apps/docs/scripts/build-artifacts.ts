// Asks the TypeScript language service about the hero samples and writes what
// it answers to src/data/artifacts.json: the compile error for leaking a
// column, the completions after `client.users.`, the hover type of `user`,
// and the OpenAPI document generated from the hero route. Fails the build if
// any of them stops being true.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const root = join(import.meta.dir, "..");
const hero = join(root, "examples/hero");
const fail = (message: string): never => {
  console.error(`build-artifacts: ${message}`);
  process.exit(1);
};

const configPath = join(root, "tsconfig.json");
const config = ts.parseJsonConfigFileContent(ts.readConfigFile(configPath, ts.sys.readFile).config, ts.sys, root);

const overrides = new Map<string, string>();
const leakPath = join(hero, "leak.ts").replace(/\\/g, "/");
const leakSource = readFileSync(leakPath, "utf8");
const leakLines = leakSource.split("\n");
const directiveIndex = leakLines.findIndex((line) => line.includes("@ts-expect-error"));
if (directiveIndex === -1) fail("leak.ts lost its @ts-expect-error directive");
overrides.set(leakPath, leakLines.filter((_, index) => index !== directiveIndex).join("\n"));

const host: ts.LanguageServiceHost = {
  getScriptFileNames: () => config.fileNames,
  getScriptVersion: () => "1",
  getScriptSnapshot: (file) => {
    const normalized = file.replace(/\\/g, "/");
    const text = overrides.get(normalized) ?? (ts.sys.fileExists(file) ? ts.sys.readFile(file) : undefined);
    return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
  },
  getCurrentDirectory: () => root,
  getCompilationSettings: () => config.options,
  getDefaultLibFileName: ts.getDefaultLibFilePath,
  fileExists: (file) => overrides.has(file.replace(/\\/g, "/")) || ts.sys.fileExists(file),
  readFile: (file) => overrides.get(file.replace(/\\/g, "/")) ?? ts.sys.readFile(file),
  readDirectory: ts.sys.readDirectory,
  directoryExists: ts.sys.directoryExists,
  getDirectories: ts.sys.getDirectories,
};
const service = ts.createLanguageService(host, ts.createDocumentRegistry());

// 1. The leak: the only diagnostic in leak.ts once the directive is gone.
const diagnostics = service.getSemanticDiagnostics(leakPath);
if (diagnostics.length !== 1) fail(`expected exactly one error in leak.ts, got ${diagnostics.length}`);
const [diagnostic] = diagnostics;
const flatten = (chain: string | ts.DiagnosticMessageChain, depth = 0): string[] => {
  if (typeof chain === "string") return [chain];
  return [`${"  ".repeat(depth)}${chain.messageText}`, ...(chain.next ?? []).flatMap((next) => flatten(next, depth + 1))];
};
const leakText = overrides.get(leakPath)!;
const start = ts.getLineAndCharacterOfPosition(ts.createSourceFile(leakPath, leakText, ts.ScriptTarget.Latest), diagnostic!.start!);
const leak = {
  code: diagnostic!.code,
  line: start.line + 1,
  column: start.character + 1,
  length: diagnostic!.length,
  token: leakText.slice(diagnostic!.start!, diagnostic!.start! + diagnostic!.length!),
  message: flatten(diagnostic!.messageText),
};
if (!leak.message.join(" ").includes("passwordHash")) fail("the leak error no longer mentions passwordHash");

// 2. Completions after `client.users.`
const clientPath = join(hero, "client.ts").replace(/\\/g, "/");
const clientSource = readFileSync(clientPath, "utf8");
const memberAt = clientSource.indexOf("client.users.get") + "client.users.".length;
const completions = service.getCompletionsAtPosition(clientPath, memberAt, {});
const members = (completions?.entries ?? [])
  .filter((entry) => entry.kind === ts.ScriptElementKind.memberVariableElement || (entry.kind as string) === "property")
  .map((entry) => entry.name)
  .sort();
if (members.join(",") !== "create,get") fail(`unexpected completions: ${members.join(",")}`);

const completionDetails = members.map((name) => {
  const details = service.getCompletionEntryDetails(clientPath, memberAt, name, {}, undefined, undefined, undefined);
  return { name, signature: ts.displayPartsToString(details?.displayParts ?? []) };
});

// 3. Completions after `user.`: the response fields, typed from the 200 schema
const fieldAt = clientSource.indexOf("user.email") + "user.".length;
const fieldEntries = (service.getCompletionsAtPosition(clientPath, fieldAt, {})?.entries ?? [])
  .filter((entry) => entry.kind === "property")
  .map((entry) => entry.name)
  .sort();
const fields = fieldEntries.map((name) => {
  const details = service.getCompletionEntryDetails(clientPath, fieldAt, name, {}, undefined, undefined, undefined);
  return { name, signature: ts.displayPartsToString(details?.displayParts ?? []) };
});
if (fieldEntries.join(",") !== "email,id") fail(`unexpected fields on user: ${fieldEntries.join(",")}`);
const quickInfo = service.getQuickInfoAtPosition(clientPath, clientSource.indexOf("const user") + "const ".length);
const userType = ts.displayPartsToString(quickInfo?.displayParts ?? []);

// 4. OpenAPI from the hero route
process.env.DATABASE_URL = ":memory:";
const { api } = await import("../examples/hero/api.js");
const spec = api.getOpenApiSpec();
const operation = spec.paths?.["/users/{id}"]?.get;
if (!operation) fail("OpenAPI document has no GET /users/{id}");

const artifacts = {
  typescript: ts.version,
  semola: JSON.parse(readFileSync(join(root, "node_modules/semola/package.json"), "utf8")).version,
  leak,
  completions: completionDetails,
  fields,
  userType,
  openapi: { openapi: spec.openapi, info: spec.info, path: "/users/{id}", operation },
};

await Bun.write(join(root, "src/data/artifacts.json"), `${JSON.stringify(artifacts, null, 2)}\n`);
console.log("build-artifacts: ok");
process.exit(0);
