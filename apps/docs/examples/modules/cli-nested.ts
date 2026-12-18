export const ran: string[] = [];

// #region cli
import { CLI } from "semola/cli";
import { z } from "zod";

export const app = new CLI({ name: "app", version: "1.0.0" });

app
  .command("db", { description: "Database tasks" })
  .command("migrate", { description: "Apply pending migrations" })
  .option("to", { schema: z.string().regex(/^\d{4}$/).optional() })
  .option("dryRun", { schema: z.boolean().default(false), aliases: ["d"] })
  .action((_args, options) => {
    ran.push(`migrate to=${options.to ?? "latest"} dryRun=${options.dryRun}`);
  });

// app db migrate --to 0042 -d
await app.parse(["db", "migrate", "--to", "0042", "-d"]);
// #endregion
