import { ConvexError } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

export const fail = (message: string): never => {
  throw new ConvexError(message);
};

export async function currentUser(ctx: QueryCtx): Promise<Doc<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  return await ctx.db
    .query("users")
    .withIndex("by_token", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier))
    .unique();
}

export async function requireUser(ctx: QueryCtx | MutationCtx): Promise<Doc<"users">> {
  return (await currentUser(ctx)) ?? fail("Please sign in first.");
}

export async function requireAdmin(ctx: QueryCtx | MutationCtx): Promise<Doc<"users">> {
  const user = await requireUser(ctx);
  if (user.role !== "admin") fail("Admins only.");
  return user;
}

export const today = () => new Date().toISOString().slice(0, 10);

export function isDate(value: string) {
  const parsed = new Date(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

export function text(value: string, label: string, min: number, max: number) {
  const clean = value.trim();
  if (clean.length < min || clean.length > max) fail(`${label} must be ${min} to ${max} characters.`);
  return clean;
}

/** An approved loan holds its tool until it is returned, even past its end date. */
export const heldUntil = (loan: Doc<"loans">, now: string) => (loan.endDate < now ? "9999-12-31" : loan.endDate);
