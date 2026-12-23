import { defineEcConfig } from "@astrojs/starlight/expressive-code";
import ecTwoSlash from "expressive-code-twoslash";
import ts from "typescript";

const extraFiles = {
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
export { redis, subscriber } from "./redis-client.js";
export declare const mailer: { send: (to: string, subject: string) => Promise<void> };
export declare const warehouse: {
  reserve: (orderId: string) => Promise<{ reservationId: string }>;
  label: (orderId: string) => Promise<{ tracking: string }>;
};`,
};

export default defineEcConfig({
  themes: ["vitesse-dark", "vitesse-light"],
  styleOverrides: {
    borderRadius: "0.5rem",
    codeFontSize: "0.8125rem",
    textMarkers: { markBackground: "rgb(128 128 128 / 0.2)", markBorderColor: "transparent" },
  },
  plugins: [
    ecTwoSlash({
      twoslashOptions: {
        extraFiles,
        compilerOptions: {
          module: ts.ModuleKind.NodeNext,
          moduleResolution: ts.ModuleResolutionKind.NodeNext,
          moduleDetection: ts.ModuleDetectionKind.Force,
          noUncheckedIndexedAccess: true,
          types: ["bun"],
        },
      },
    }),
  ],
});
