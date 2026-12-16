// #region db
import { boolean, createOrm, defineTable, string, uuid } from "semola/orm";

const todos = defineTable({
  sqlName: "todos",
  columns: {
    id: uuid("id").primaryKey().default(() => crypto.randomUUID()),
    title: string("title").notNull(),
    done: boolean("done").notNull().default(() => false),
  },
});

const db = createOrm({ client: new Bun.SQL(":memory:"), tables: { todos } });

// A project creates tables with generated migrations. One statement does it here.
await db.$raw.unsafe("CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT NOT NULL, done INTEGER NOT NULL)");

await db.todos.createMany({
  data: [{ title: "Define a table" }, { title: "Run a query", done: true }],
});

const open = await db.todos.findMany({ where: { done: false } });
console.log(open);
// #endregion

export { db, open };
