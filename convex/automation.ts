import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, query, type MutationCtx } from "./_generated/server";
import { requireAdmin, today } from "./lib";
import { signJwt } from "./jwt";

const MINUTE = 60_000;
const BACKOFF = [10_000, MINUTE, 5 * MINUTE, 30 * MINUTE];
const MAX_ATTEMPTS = BACKOFF.length + 1;
const LEASE = 15 * MINUTE;

// ---- Convex -> n8n ---------------------------------------------------------

/** Only what a notification needs: no email, no user id, no description. */
export const payload = internalQuery({
  args: { eventId: v.id("automationEvents") },
  handler: async (ctx, { eventId }) => {
    const event = await ctx.db.get(eventId);
    if (!event || event.status !== "queued") return null;
    const loan = await ctx.db.get(event.loanId);
    if (!loan) return null;
    const tool = await ctx.db.get(loan.toolId);
    const toOwner = event.loanStatus === "pending" || event.loanStatus === "cancelled";
    const recipient = await ctx.db.get(toOwner ? loan.ownerId : loan.borrowerId);
    return {
      eventKey: event.key, loanStatus: event.loanStatus, recipientName: recipient?.name ?? "Neighbor",
      toolName: tool?.name ?? "a tool", startDate: loan.startDate, endDate: loan.endDate,
    };
  },
});

export const deliver = internalAction({
  args: { eventId: v.id("automationEvents") },
  handler: async (ctx, { eventId }) => {
    const body = await ctx.runQuery(internal.automation.payload, { eventId });
    if (!body) return;
    let accepted = false;
    try {
      const url = process.env.N8N_WEBHOOK_URL;
      const secret = process.env.CONVEX_TO_N8N_SECRET;
      if (!url || !secret) throw new Error("N8N_WEBHOOK_URL or CONVEX_TO_N8N_SECRET is not set");
      const response = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${await signJwt(secret, "n8n:loan-event", body)}` },
        signal: AbortSignal.timeout(10_000),
      });
      accepted = response.ok;
      if (!accepted) console.error(`n8n answered ${response.status} for ${body.eventKey}`);
    } catch (error) {
      console.error(`Could not reach n8n for ${body.eventKey}:`, error instanceof Error ? error.message : "unknown error");
    }
    await ctx.runMutation(internal.automation.recordDelivery, { eventId, accepted });
  },
});

export const recordDelivery = internalMutation({
  args: { eventId: v.id("automationEvents"), accepted: v.boolean() },
  handler: async (ctx, { eventId, accepted }) => {
    const event = await ctx.db.get(eventId);
    // n8n may already have claimed or finished the event: never move it backwards.
    if (!event || event.status !== "queued") return;
    const attempts = event.attempts + 1;
    const status = accepted ? "dispatched" : attempts >= MAX_ATTEMPTS ? "failed" : "queued";
    await ctx.db.patch(eventId, { attempts, status, updatedAt: Date.now() });
    if (status === "queued") await ctx.scheduler.runAfter(BACKOFF[attempts - 1], internal.automation.deliver, { eventId });
  },
});

/** Cron: picks up events that were handed over but never finished. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    // "queued" waits longer than the longest backoff, so a planned retry is left alone.
    for (const [status, age] of [["queued", 45 * MINUTE], ["dispatched", LEASE], ["claimed", LEASE]] as const) {
      const stale = await ctx.db.query("automationEvents")
        .withIndex("by_status", (q) => q.eq("status", status).lt("updatedAt", now - age)).take(100);
      for (const event of stale) {
        const retry = event.kind === "request_notification" && event.attempts < MAX_ATTEMPTS;
        await ctx.db.patch(event._id, { status: retry ? "queued" : "failed", claimedBy: undefined, updatedAt: now });
        if (retry) await ctx.scheduler.runAfter(0, internal.automation.deliver, { eventId: event._id });
      }
    }
  },
});

// ---- n8n -> Convex (reached only through the signed endpoints in http.ts) --

const byKey = (ctx: MutationCtx, key: string) =>
  ctx.db.query("automationEvents").withIndex("by_key", (q) => q.eq("key", key)).unique();

/** Overdue loans still to be reminded today. One event per loan per day. */
export const overdue = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = today();
    const loans = await ctx.db.query("loans")
      .withIndex("by_status_end", (q) => q.eq("status", "approved").lt("endDate", now)).take(500);
    const due = [];
    for (const loan of loans) {
      const key = `overdue:${loan._id}:${now}`;
      const event = await byKey(ctx, key);
      if (event?.status === "sent") continue;
      if (!event) {
        await ctx.db.insert("automationEvents", {
          key, loanId: loan._id, kind: "overdue_reminder", loanStatus: loan.status,
          status: "queued", attempts: 0, updatedAt: Date.now(),
        });
      }
      const [tool, borrower] = await Promise.all([ctx.db.get(loan.toolId), ctx.db.get(loan.borrowerId)]);
      due.push({
        eventKey: key, recipientName: borrower?.name ?? "Neighbor", toolName: tool?.name ?? "a tool", endDate: loan.endDate,
      });
    }
    return due;
  },
});

/** At most one claimant may send. The same claimant can ask again if it lost the answer. */
export const claim = internalMutation({
  args: { eventKey: v.string(), claimant: v.string() },
  handler: async (ctx, { eventKey, claimant }) => {
    const event = await byKey(ctx, eventKey);
    if (!event || event.status === "sent" || event.status === "skipped") return { claimed: false };
    const leased = event.status === "claimed" && event.updatedAt > Date.now() - LEASE;
    if (leased) return { claimed: event.claimedBy === claimant };
    const loan = await ctx.db.get(event.loanId);
    const returned = event.kind === "overdue_reminder" && loan?.status !== "approved";
    await ctx.db.patch(event._id, returned
      ? { status: "skipped", updatedAt: Date.now() }
      : { status: "claimed", claimedBy: claimant, updatedAt: Date.now() });
    return { claimed: !returned };
  },
});

export const complete = internalMutation({
  args: { eventKey: v.string(), claimant: v.string() },
  handler: async (ctx, { eventKey, claimant }) => {
    const event = await byKey(ctx, eventKey);
    if (!event || event.claimedBy !== claimant) return { recorded: false };
    if (event.status !== "sent") await ctx.db.patch(event._id, { status: "sent", updatedAt: Date.now() });
    return { recorded: true };
  },
});

export const recordFailure = internalMutation({
  args: { key: v.string(), workflow: v.string(), node: v.string(), message: v.string() },
  handler: async (ctx, args) => {
    const seen = await ctx.db.query("automationFailures").withIndex("by_key", (q) => q.eq("key", args.key)).unique();
    if (!seen) await ctx.db.insert("automationFailures", args);
    return { recorded: true };
  },
});

/** Admin view: failed workflow runs and notifications that were given up on. */
export const problems = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const runs = await ctx.db.query("automationFailures").order("desc").take(20);
    const events: Doc<"automationEvents">[] = await ctx.db.query("automationEvents")
      .withIndex("by_status", (q) => q.eq("status", "failed")).order("desc").take(20);
    return [
      ...runs.map((run) => ({ _id: run._id as string, at: run._creationTime, title: `${run.workflow}, step "${run.node}"`, detail: run.message })),
      ...events.map((event) => ({
        _id: event._id as string, at: event.updatedAt,
        title: event.kind === "overdue_reminder" ? "Overdue reminder not confirmed" : "Notification not delivered",
        detail: `Gave up after ${event.attempts} delivery attempts.`,
      })),
    ].sort((a, b) => b.at - a.at);
  },
});
