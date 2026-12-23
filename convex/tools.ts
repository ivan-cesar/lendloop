import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, heldUntil, requireUser, text, today } from "./lib";
import { setLoanStatus } from "./loans";
import { category, condition } from "./schema";

const fields = { name: v.string(), category, condition, description: v.string() };

const clean = <T extends { name: string; description: string }>(tool: T): T => ({
  ...tool,
  name: text(tool.name, "Name", 2, 60),
  description: text(tool.description, "Description", 1, 300),
});

const approvedLoans = (ctx: QueryCtx, toolId: Id<"tools">) =>
  ctx.db.query("loans").withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "approved")).collect();

/** The only query open to signed-out visitors: name and category, nothing else. */
export const listPublic = query({
  args: {},
  handler: async (ctx) => {
    const tools = await ctx.db.query("tools").withIndex("by_removed", (q) => q.eq("removed", false)).order("desc").take(60);
    return tools.map(({ name, category }) => ({ name, category }));
  },
});

export const list = query({
  args: { category: v.optional(category), mine: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const tools = args.mine
      ? await ctx.db.query("tools").withIndex("by_owner", (q) => q.eq("ownerId", user._id).eq("removed", false)).order("desc").take(200)
      : await ctx.db.query("tools").withIndex("by_removed", (q) => q.eq("removed", false)).order("desc").take(200);
    const now = today();
    return await Promise.all(
      tools
        .filter((tool) => !args.category || tool.category === args.category)
        .map(async (tool) => {
          const owner = await ctx.db.get(tool.ownerId);
          const loans = await approvedLoans(ctx, tool._id);
          return {
            _id: tool._id, name: tool.name, category: tool.category,
            condition: tool.condition, description: tool.description,
            available: !loans.some((loan) => loan.startDate <= now && heldUntil(loan, now) >= now),
            ownerName: owner?.name ?? "Former neighbor",
            trustedLender: owner?.trustedLender ?? false,
            isMine: tool.ownerId === user._id,
          };
        }),
    );
  },
});

export const create = mutation({
  args: fields,
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    return await ctx.db.insert("tools", { ...clean(args), ownerId: user._id, removed: false });
  },
});

async function liveTool(ctx: MutationCtx, toolId: Id<"tools">) {
  const tool = await ctx.db.get(toolId);
  return tool && !tool.removed ? tool : fail("Tool not found.");
}

export const update = mutation({
  args: { toolId: v.id("tools"), ...fields },
  handler: async (ctx, { toolId, ...args }) => {
    const user = await requireUser(ctx);
    const tool = await liveTool(ctx, toolId);
    if (tool.ownerId !== user._id) fail("You can only edit your own listings.");
    await ctx.db.patch(toolId, clean(args));
  },
});

export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, { toolId }) => {
    const user = await requireUser(ctx);
    const tool = await liveTool(ctx, toolId);
    if (tool.ownerId !== user._id && user.role !== "admin") fail("You can only delete your own listings.");
    // An admin may take a listing down at any time; the running loan stays trackable.
    if (user.role !== "admin" && (await approvedLoans(ctx, toolId)).length > 0) {
      fail("This tool has an approved loan. Mark it as returned first.");
    }
    const pending = await ctx.db
      .query("loans").withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "pending")).collect();
    for (const loan of pending) await setLoanStatus(ctx, loan, "declined");
    await ctx.db.patch(toolId, { removed: true });
  },
});
