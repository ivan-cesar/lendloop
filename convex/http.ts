import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { httpAction, type ActionCtx } from "./_generated/server";
import { verifyJwt } from "./jwt";

const http = httpRouter();
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

const str = (value: unknown, max = 200) => {
  if (typeof value !== "string" || !value) throw new TypeError("Expected a string");
  return value.slice(0, max);
};

/** Every endpoint takes its input from the signed claims only; an unsigned body is ignored. */
function signedRoute(name: string, run: (ctx: ActionCtx, claims: Record<string, unknown>) => Promise<unknown>) {
  http.route({
    path: `/automation/${name}`,
    method: "POST",
    handler: httpAction(async (ctx, request) => {
      const secret = process.env.N8N_TO_CONVEX_SECRET;
      if (!secret) return json(500, { error: "Not configured" });
      const token = request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "";
      const claims = await verifyJwt(secret, `convex:${name}`, token);
      if (!claims) return json(401, { error: "Invalid signature" });
      try {
        return json(200, await run(ctx, claims));
      } catch (error) {
        if (error instanceof TypeError) return json(400, { error: "Invalid claims" });
        throw error;
      }
    }),
  });
}

signedRoute("overdue", async (ctx) => ({ loans: await ctx.runMutation(internal.automation.overdue, {}) }));
signedRoute("claim", (ctx, c) =>
  ctx.runMutation(internal.automation.claim, { eventKey: str(c.eventKey), claimant: str(c.claimant) }));
signedRoute("complete", (ctx, c) =>
  ctx.runMutation(internal.automation.complete, { eventKey: str(c.eventKey), claimant: str(c.claimant) }));
signedRoute("error", (ctx, c) =>
  ctx.runMutation(internal.automation.recordFailure, {
    key: str(c.key), workflow: str(c.workflow), node: str(c.node), message: str(c.message, 300),
  }));

export default http;
