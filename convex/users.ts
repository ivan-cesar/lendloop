import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { currentUser, fail, requireAdmin } from "./lib";

/** Called after sign-in. The role is never read from the client. */
export const store = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = (await ctx.auth.getUserIdentity()) ?? fail("Please sign in first.");
    const name = (identity.givenName || identity.name?.split(" ")[0] || "Neighbor").slice(0, 40);
    const existing = await currentUser(ctx);
    if (existing) {
      if (existing.name !== name) await ctx.db.patch(existing._id, { name });
      return existing._id;
    }
    return await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier, name, role: "user", trustedLender: false,
    });
  },
});

export const me = query({
  args: {},
  handler: async (ctx) => {
    const user = await currentUser(ctx);
    return user && { _id: user._id, name: user.name, role: user.role, trustedLender: user.trustedLender };
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const users = await ctx.db.query("users").order("desc").take(200);
    return users.map(({ _id, name, role, trustedLender }) => ({ _id, name, role, trustedLender }));
  },
});

export const setTrusted = mutation({
  args: { userId: v.id("users"), trusted: v.boolean() },
  handler: async (ctx, { userId, trusted }) => {
    await requireAdmin(ctx);
    if (!(await ctx.db.get(userId))) fail("User not found.");
    await ctx.db.patch(userId, { trustedLender: trusted });
  },
});

/** Only callable by someone with deployment access: npx convex run users:setRole */
export const setRole = internalMutation({
  args: { userId: v.id("users"), role: v.union(v.literal("user"), v.literal("admin")) },
  handler: async (ctx, { userId, role }) => await ctx.db.patch(userId, { role }),
});
