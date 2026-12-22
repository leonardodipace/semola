import { createTwoslasher, type TwoslashReturn } from "twoslash";
import ts from "typescript";
import { fromSite } from "./paths";

// The app's own modules that samples import, such as `./db.js`. Twoslash compiles them; pages never show them.
const APP_FILES = {
  "db.ts": `import { createOrm, date, defineTable, string, uuid } from "semola/orm";

export const users = defineTable({
  sqlName: "users",
  columns: {
    id: uuid("id").primaryKey().default(() => crypto.randomUUID()),
    email: string("email").notNull().unique(),
    passwordHash: string("password_hash").notNull(),
    createdAt: date("created_at").notNull().default(() => new Date()),
  },
});

export const db = createOrm({ client: new Bun.SQL(":memory:"), tables: { users } });`,
  "redis-client.ts": `export const redis = new Bun.RedisClient();
export const subscriber = new Bun.RedisClient();`,
  "services.ts": `import { createOrm, defineTable, string, uuid } from "semola/orm";

const orders = defineTable({
  sqlName: "orders",
  columns: {
    id: uuid("id").primaryKey().default(() => crypto.randomUUID()),
    sku: string("sku").notNull(),
    email: string("email").notNull(),
  },
});

export const db = createOrm({ client: new Bun.SQL(":memory:"), tables: { orders } });
export const redis = new Bun.RedisClient();
export const subscriber = new Bun.RedisClient();
export declare const mailer: { send: (to: string, subject: string) => Promise<void> };
export declare const warehouse: {
  reserve: (orderId: string) => Promise<{ reservationId: string }>;
  label: (orderId: string) => Promise<{ tracking: string }>;
};`,
};

const twoslasher = createTwoslasher({
  tsModule: ts,
  // Imports of semola, zod and the other samples' libraries resolve from the site's node_modules.
  vfsRoot: fromSite().replace(/\\/g, "/"),
  extraFiles: APP_FILES,
  compilerOptions: {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    moduleDetection: ts.ModuleDetectionKind.Force,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    noUncheckedIndexedAccess: true,
    types: ["bun"],
    typeRoots: [fromSite("node_modules", "@types").replace(/\\/g, "/")],
  },
});

const cache = new Map<string, TwoslashReturn>();

// Throws if the sample does not compile. Code above `// ---cut---` compiles but is not shown.
export const runTwoslash = (code: string) => {
  const cached = cache.get(code);
  if (cached) return cached;

  const result = twoslasher(code, "ts");
  cache.set(code, result);

  return result;
};

// A sample that should fail to compile, with its one error as the compiler reports it.
export const compileError = (code: string) => {
  const result = twoslasher(code, "ts", { handbookOptions: { noErrorValidation: true } });
  const [error] = result.errors;
  if (!error || result.errors.length > 1) throw new Error(`Expected exactly one compile error, found ${result.errors.length}:\n${result.code}`);

  // Each level of the message chain is indented two more spaces.
  const [message = "", ...reasons] = error.text.split("\n");

  return {
    // ---cut-after--- keeps the newline before it.
    shown: result.code.trimEnd(),
    line: error.line,
    character: error.character,
    length: error.length,
    code: error.code,
    message,
    reasons: reasons.map((text) => ({ depth: text.search(/\S/) / 2, text: text.trim() })),
  };
};
