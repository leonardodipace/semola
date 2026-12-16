import { defineConfig } from "semola";

export default defineConfig({
  orm: { schema: "../orm-queries.ts" },
});
