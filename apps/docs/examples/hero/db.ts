// #region db
import { createOrm, date, defineTable, string, uuid } from "semola/orm";

export const users = defineTable({
  sqlName: "users",
  columns: {
    id: uuid("id").primaryKey().default(() => crypto.randomUUID()),
    email: string("email").notNull().unique(),
    passwordHash: string("password_hash").notNull(),
    createdAt: date("created_at").notNull().default(() => new Date()),
  },
});

export const db = createOrm({
  client: new Bun.SQL(process.env.DATABASE_URL ?? ":memory:"),
  tables: { users },
});
// #endregion
