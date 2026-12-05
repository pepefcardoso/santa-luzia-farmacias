import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { staffUser } from "@/modules/identity/schema";

export const pushSubscription = pgTable(
  "push_subscription",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffUser.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("push_subscription_staff_id_idx").on(table.staffId)],
);

export type PushSubscriptionRow = typeof pushSubscription.$inferSelect;
export type NewPushSubscriptionRow = typeof pushSubscription.$inferInsert;
