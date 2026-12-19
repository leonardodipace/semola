// Every recorded file in src/data starts with the day it was recorded and the
// semola release it was recorded against, and the site shows both next to the fact.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const recorded = () => ({
  recordedAt: new Date().toISOString().slice(0, 10),
  semola: JSON.parse(readFileSync(join(import.meta.dir, "../../node_modules/semola/package.json"), "utf8")).version as string,
});
