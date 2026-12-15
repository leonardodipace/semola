import { boolean, date, string, uuid } from "../column/index.js";
import { defineTable } from "../table/index.js";

export const usersTable = defineTable({
  sqlName: "users",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    firstName: string("first_name").notNull(),
    createdAt: date("created_at").notNull(),
    isActive: boolean("is_active")
      .notNull()
      .default(() => true),
  },
});

export const postsTable = defineTable({
  sqlName: "posts",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    title: string("title").notNull(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => usersTable.columns.id),
  },
});
