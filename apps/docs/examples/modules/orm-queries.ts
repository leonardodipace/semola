// #region tables
import {
  createOrm,
  date,
  defineTable,
  many,
  number,
  one,
  string,
  uuid,
} from "semola/orm";

export const authors = defineTable({
  sqlName: "authors",
  columns: {
    id: uuid("id").primaryKey().default(() => crypto.randomUUID()),
    name: string("name").notNull(),
  },
});

export const posts = defineTable({
  sqlName: "posts",
  columns: {
    id: uuid("id").primaryKey().default(() => crypto.randomUUID()),
    authorId: uuid("author_id").notNull().references(() => authors.columns.id),
    title: string("title").notNull(),
    views: number("views").notNull().default(() => 0),
    publishedAt: date("published_at"),
  },
});

export const db = createOrm({
  // A file, not ":memory:": the migration CLI opens this same client.
  client: new Bun.SQL(process.env.DATABASE_URL ?? "file:./blog.db"),
  tables: { authors, posts },
  relations: {
    authors: { posts: many(() => posts) },
    posts: { author: one("authorId", () => authors) },
  },
});
// #endregion

export const run = async () => {
  // #region queries
  const ada = await db.authors.create({ data: { name: "Ada" } });

  await db.posts.createMany({
    data: [
      { authorId: ada.id, title: "Notes on the engine", views: 120 },
      { authorId: ada.id, title: "Sketch of the analytical engine", views: 40 },
    ],
  });

  const popular = await db.posts.findMany({
    where: { views: { gte: 100 } },
    orderBy: { views: "desc" },
    include: { author: true },
    take: 10,
  });

  await db.$transaction(async (tx) => {
    await tx.posts.updateMany({
      where: { authorId: ada.id },
      data: { publishedAt: new Date() },
    });
    await tx.authors.update({
      where: { id: ada.id },
      data: { name: "Ada Lovelace" },
    });
  });
  // #endregion

  return popular;
};
