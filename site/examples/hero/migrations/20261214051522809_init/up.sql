CREATE TABLE "users" (
    "id" TEXT CONSTRAINT "users_pkey" PRIMARY KEY NOT NULL,
    "email" TEXT NOT NULL CONSTRAINT "users_email_key" UNIQUE,
    "password_hash" TEXT NOT NULL,
    "created_at" TEXT NOT NULL
);
