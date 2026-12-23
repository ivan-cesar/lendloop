import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const category = v.union(
  v.literal("power tools"), v.literal("hand tools"), v.literal("garden"),
  v.literal("kitchen"), v.literal("camping"), v.literal("other"),
);
export const condition = v.union(v.literal("like new"), v.literal("good"), v.literal("worn"));
export const loanStatus = v.union(
  v.literal("pending"), v.literal("approved"), v.literal("declined"),
  v.literal("cancelled"), v.literal("returned"),
);

export default defineSchema({
  // No email address is stored: the app never needs one.
  users: defineTable({
    tokenIdentifier: v.string(),
    name: v.string(),
    role: v.union(v.literal("user"), v.literal("admin")),
    trustedLender: v.boolean(),
  }).index("by_token", ["tokenIdentifier"]),

  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category,
    condition,
    description: v.string(),
    // Removed listings are hidden, not deleted, so loan history stays readable.
    removed: v.boolean(),
  })
    .index("by_removed", ["removed"])
    .index("by_owner", ["ownerId", "removed"]),

  loans: defineTable({
    toolId: v.id("tools"),
    ownerId: v.id("users"),
    borrowerId: v.id("users"),
    startDate: v.string(), // YYYY-MM-DD, inclusive, UTC
    endDate: v.string(),
    status: loanStatus,
  })
    .index("by_tool_status", ["toolId", "status"])
    .index("by_owner", ["ownerId"])
    .index("by_borrower", ["borrowerId"])
    .index("by_status_end", ["status", "endDate"]),

  // Outbox and activity log. `key` is the idempotency key.
  automationEvents: defineTable({
    key: v.string(),
    loanId: v.id("loans"),
    kind: v.union(v.literal("request_notification"), v.literal("overdue_reminder")),
    loanStatus,
    status: v.union(
      v.literal("queued"), v.literal("dispatched"), v.literal("claimed"),
      v.literal("sent"), v.literal("skipped"), v.literal("failed"),
    ),
    attempts: v.number(),
    claimedBy: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_loan", ["loanId"])
    .index("by_status", ["status", "updatedAt"]),

  automationFailures: defineTable({
    key: v.string(),
    workflow: v.string(),
    node: v.string(),
    message: v.string(),
  }).index("by_key", ["key"]),
});
