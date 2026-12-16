import { defineConfig } from "semola";

export default defineConfig({
  orm: { schema: "./db.ts" },
});
