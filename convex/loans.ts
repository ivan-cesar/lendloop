import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, heldUntil, isDate, requireAdmin, requireUser, today } from "./lib";

const MAX_DAYS = 30;

/** Writes the outbox row in the same transaction as the change, then schedules delivery. */
async function queueNotification(ctx: MutationCtx, loanId: Id<"loans">, loanStatus: Doc<"loans">["status"]) {
  const eventId = await ctx.db.insert("automationEvents", {
    key: `loan:${loanId}:${loanStatus}`, loanId, kind: "request_notification",
    loanStatus, status: "queued", attempts: 0, updatedAt: Date.now(),
  });
  await ctx.scheduler.runAfter(0, internal.automation.deliver, { eventId });
}

export async function setLoanStatus(ctx: MutationCtx, loan: Doc<"loans">, status: Doc<"loans">["status"]) {
  await ctx.db.patch(loan._id, { status });
  await queueNotification(ctx, loan._id, status);
}

async function assertFree(ctx: MutationCtx, toolId: Id<"tools">, startDate: string, endDate: string) {
  const now = today();
  const approved = await ctx.db
    .query("loans").withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "approved")).collect();
  if (approved.some((loan) => loan.startDate <= endDate && heldUntil(loan, now) >= startDate)) {
    fail("This tool is already lent out for some of those dates.");
  }
}

export const request = mutation({
  args: { toolId: v.id("tools"), startDate: v.string(), endDate: v.string() },
  handler: async (ctx, { toolId, startDate, endDate }) => {
    const user = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool || tool.removed) return fail("Tool not found.");
    if (tool.ownerId === user._id) fail("This is your own tool.");
    if (!isDate(startDate) || !isDate(endDate)) fail("Please enter valid dates.");
    if (startDate < today()) fail("The start date is in the past.");
    if (endDate < startDate) fail("The end date is before the start date.");
    if (Date.parse(endDate) - Date.parse(startDate) >= MAX_DAYS * 86_400_000) fail(`Loans are limited to ${MAX_DAYS} days.`);
    const pending = await ctx.db
      .query("loans").withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "pending")).collect();
    if (pending.some((loan) => loan.borrowerId === user._id)) fail("You already have a pending request for this tool.");
    await assertFree(ctx, toolId, startDate, endDate);
    const loanId = await ctx.db.insert("loans", {
      toolId, ownerId: tool.ownerId, borrowerId: user._id, startDate, endDate, status: "pending",
    });
    await queueNotification(ctx, loanId, "pending");
    return loanId;
  },
});

async function ownLoan(ctx: MutationCtx, loanId: Id<"loans">, side: "ownerId" | "borrowerId", expected: Doc<"loans">["status"]) {
  const user = await requireUser(ctx);
  const loan = await ctx.db.get(loanId);
  // Same message either way, so loan ids cannot be probed.
  if (!loan || loan[side] !== user._id) return fail("Loan not found.");
  if (loan.status !== expected) fail(`This loan is already ${loan.status}.`);
  return loan;
}

export const decide = mutation({
  args: { loanId: v.id("loans"), approve: v.boolean() },
  handler: async (ctx, { loanId, approve }) => {
    const loan = await ownLoan(ctx, loanId, "ownerId", "pending");
    if (approve) {
      if (loan.endDate < today()) fail("These dates have passed. Decline the request instead.");
      await assertFree(ctx, loan.toolId, loan.startDate, loan.endDate);
    }
    await setLoanStatus(ctx, loan, approve ? "approved" : "declined");
  },
});

export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => setLoanStatus(ctx, await ownLoan(ctx, loanId, "borrowerId", "pending"), "cancelled"),
});

/** The lender confirms the return: they are the one who has the tool back. */
export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => setLoanStatus(ctx, await ownLoan(ctx, loanId, "ownerId", "approved"), "returned"),
});

async function present(ctx: QueryCtx, loan: Doc<"loans">) {
  const [tool, owner, borrower, events] = await Promise.all([
    ctx.db.get(loan.toolId), ctx.db.get(loan.ownerId), ctx.db.get(loan.borrowerId),
    ctx.db.query("automationEvents").withIndex("by_loan", (q) => q.eq("loanId", loan._id)).order("desc").take(5),
  ]);
  return {
    _id: loan._id, startDate: loan.startDate, endDate: loan.endDate, status: loan.status,
    overdue: loan.status === "approved" && loan.endDate < today(),
    toolName: tool?.name ?? "Removed tool",
    ownerName: owner?.name ?? "Former neighbor",
    borrowerName: borrower?.name ?? "Former neighbor",
    activity: events.map(({ _id, kind, loanStatus, status, updatedAt }) => ({ _id, kind, loanStatus, status, updatedAt })),
  };
}

export const mine = query({
  args: { side: v.union(v.literal("borrowing"), v.literal("lending")) },
  handler: async (ctx, { side }) => {
    const user = await requireUser(ctx);
    const loans = side === "borrowing"
      ? await ctx.db.query("loans").withIndex("by_borrower", (q) => q.eq("borrowerId", user._id)).order("desc").take(100)
      : await ctx.db.query("loans").withIndex("by_owner", (q) => q.eq("ownerId", user._id)).order("desc").take(100);
    return await Promise.all(loans.map((loan) => present(ctx, loan)));
  },
});

export const listAll = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    return await Promise.all((await ctx.db.query("loans").order("desc").take(200)).map((loan) => present(ctx, loan)));
  },
});
