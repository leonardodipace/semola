export const seen: string[] = [];

// #region cli
import { CLI } from "semola/cli";
import { z } from "zod";

export const program = new CLI({
  name: "ops",
  version: "1.0.0",
  description: "Ops tasks",
});

program
  .command("reindex")
  .argument("table", { schema: z.string() })
  .option("batch", { schema: z.coerce.number().int().min(1), aliases: ["b"] })
  .option("dry-run", { schema: z.boolean().default(false) })
  .action((args, options) => {
    seen.push(`${args.table} ${options.batch} ${options["dry-run"]}`);
  });
// #endregion
