import { defineEcConfig } from "@astrojs/starlight/expressive-code";
import { pluginLineNumbers } from "@expressive-code/plugin-line-numbers";
import ecTwoSlash from "expressive-code-twoslash";
import { createCssVariablesTheme } from "shiki";
import ts from "typescript";

const dark = {
  background: "#0f0f11",
  foreground: "#dbdee3",
  "token-keyword": "#f4a19e",
  "token-string": "#b1d89d",
  "token-string-expression": "#b1d89d",
  "token-function": "#f4cf7d",
  "token-constant": "#85d2e5",
  "token-parameter": "#e7d3c4",
  "token-comment": "#8f929a",
  "token-punctuation": "#a2a5aa",
  "token-link": "#b1d89d",
  "ansi-green": "#7cd591",
  "ansi-red": "#f97770",
};

const light = {
  background: "#f5f7fa",
  foreground: "#202226",
  "token-keyword": "#ac3037",
  "token-string": "#2c6a31",
  "token-string-expression": "#2c6a31",
  "token-function": "#855412",
  "token-constant": "#00638a",
  "token-parameter": "#68432f",
  "token-comment": "#66696f",
  "token-punctuation": "#53555a",
  "token-link": "#2c6a31",
  "ansi-green": "#21763c",
  "ansi-red": "#be2f2c",
};

const themeOf = (type, colors) => {
  const css = JSON.stringify(createCssVariablesTheme());
  const theme = JSON.parse(css.replace(/var\(--shiki-([\w-]+)\)/g, (_, name) => colors[name] ?? colors.foreground));

  return { ...theme, name: `semola-${type}`, type };
};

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
  themes: [themeOf("dark", dark), themeOf("light", light)],
  minSyntaxHighlightingColorContrast: 0,
  defaultProps: { showLineNumbers: false },
  styleOverrides: {
    borderColor: "var(--line)",
    borderRadius: "var(--radius-lg)",
    codeBackground: "var(--code-bg)",
    codeFontFamily: "var(--font-mono)",
    codeFontSize: "0.8125rem",
    codeLineHeight: "1.7",
    codePaddingBlock: "var(--space-4)",
    codePaddingInline: "var(--space-4)",
    uiFontFamily: "var(--font-mono)",
    uiFontSize: "var(--text-xs)",
    frames: {
      copyIcon: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.35' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='5.5' y='5.5' width='8' height='8' rx='1.5'/%3E%3Cpath d='M10.5 3.5v-.5A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5'/%3E%3C/svg%3E")`,
      editorActiveTabBackground: "transparent",
      editorActiveTabBorderColor: "transparent",
      editorActiveTabForeground: "var(--text-2)",
      editorActiveTabIndicatorTopColor: "transparent",
      editorBackground: "var(--code-bg)",
      editorTabBarBackground: "var(--code-bg)",
      editorTabBarBorderBottomColor: "var(--line)",
      frameBoxShadowCssValue: "var(--highlight-top), var(--shadow-sm)",
      terminalBackground: "var(--terminal-bg)",
      terminalTitlebarBackground: "var(--terminal-bg)",
      terminalTitlebarBorderBottomColor: "var(--line)",
      terminalTitlebarForeground: "var(--text-3)",
    },
    lineNumbers: { foreground: "var(--code-gutter)", highlightForeground: "var(--code-gutter)" },
    textMarkers: {
      lineMarkerAccentWidth: "2px",
      markBackground: "var(--code-line-highlight)",
      markBorderColor: "var(--accent)",
    },
    twoSlash: {
      background: "var(--surface-2)",
      borderColor: "var(--line-strong)",
      textColor: "var(--text-2)",
    },
  },
  plugins: [
    pluginLineNumbers(),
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
