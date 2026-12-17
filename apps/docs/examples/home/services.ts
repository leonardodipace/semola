// Stand-ins for the app's own code, so the home page sample in toolkit.ts compiles.
import { createOrm, defineTable, string, uuid } from "semola/orm";

const orders = defineTable({
  sqlName: "orders",
  columns: {
    id: uuid("id").primaryKey().default(() => crypto.randomUUID()),
    sku: string("sku").notNull(),
    email: string("email").notNull(),
  },
});

export const db = createOrm({
  client: new Bun.SQL(process.env.DATABASE_URL ?? ":memory:"),
  tables: { orders },
});

export const redis = new Bun.RedisClient(process.env.REDIS_URL ?? "redis://localhost:6379");
export const subscriber = new Bun.RedisClient(process.env.REDIS_URL ?? "redis://localhost:6379");

export const sent: string[] = [];

export const mailer = {
  send: async (to: string, subject: string) => {
    sent.push(`${to}: ${subject}`);
  },
};

export const warehouse = {
  reserve: async (orderId: string) => ({ reservationId: `res_${orderId}` }),
  label: async (orderId: string) => ({ tracking: `trk_${orderId}` }),
};
