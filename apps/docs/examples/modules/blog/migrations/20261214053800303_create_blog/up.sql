CREATE TABLE "authors" (
    "id" TEXT CONSTRAINT "authors_pkey" PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL
);

CREATE TABLE "posts" (
    "id" TEXT CONSTRAINT "posts_pkey" PRIMARY KEY NOT NULL,
    "author_id" TEXT NOT NULL CONSTRAINT "posts_author_id_fkey" REFERENCES "authors" ("id"),
    "title" TEXT NOT NULL,
    "views" REAL NOT NULL,
    "published_at" TEXT
);
