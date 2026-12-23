/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { signJwt, verifyJwt } from "../convex/jwt";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.*s");
const TO_N8N = "a".repeat(40);
const TO_CONVEX = "b".repeat(40);
const drill = { name: "Drill", category: "power tools", condition: "good", description: "18 V" } as const;
let n8n: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-10T12:00:00Z"));
  vi.stubEnv("N8N_WEBHOOK_URL", "https://n8n.test/webhook/lendloop-loan-event");
  vi.stubEnv("CONVEX_TO_N8N_SECRET", TO_N8N);
  vi.stubEnv("N8N_TO_CONVEX_SECRET", TO_CONVEX);
  n8n = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", n8n);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function setup() {
  const t = convexTest(schema, modules);
  const join = async (name: string) => {
    const as = t.withIdentity({ name, tokenIdentifier: `clerk|${name}` });
    return { as, id: await as.mutation(api.users.store, {}) };
  };
  const [ana, ben, cleo] = [await join("Ana"), await join("Ben"), await join("Cleo")];
  await t.mutation(internal.users.setRole, { userId: cleo.id, role: "admin" });
  const toolId = await ana.as.mutation(api.tools.create, drill);
  const ask = (who: typeof ben, startDate: string, endDate: string) => who.as.mutation(api.loans.request, { toolId, startDate, endDate });
  const post = async (route: string, claims = {}, secret = TO_CONVEX, audience = `convex:${route}`) =>
    t.fetch(`/automation/${route}`, { method: "POST", headers: { Authorization: `Bearer ${await signJwt(secret, audience, claims)}` } });
  const settle = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  return { t, ana, ben, cleo, toolId, ask, post, settle };
}

test("visitors see names and categories only", async () => {
  const { t } = await setup();
  expect(await t.query(api.tools.listPublic, {})).toEqual([{ name: "Drill", category: "power tools" }]);
  await expect(t.query(api.tools.list, {})).rejects.toThrow("sign in");
  await expect(t.mutation(api.tools.create, drill)).rejects.toThrow("sign in");
});

test("users act on their own listings and loans only", async () => {
  const { ana, ben, toolId, ask } = await setup();
  await expect(ben.as.mutation(api.tools.update, { toolId, ...drill })).rejects.toThrow("your own");
  await expect(ben.as.mutation(api.tools.remove, { toolId })).rejects.toThrow("your own");
  await expect(ask(ana, "2027-01-11", "2027-01-12")).rejects.toThrow("own tool");
  const loanId = await ask(ben, "2027-01-11", "2027-01-12");
  await expect(ben.as.mutation(api.loans.decide, { loanId, approve: true })).rejects.toThrow("not found");
  await ana.as.mutation(api.loans.decide, { loanId, approve: true });
  await expect(ben.as.mutation(api.loans.markReturned, { loanId })).rejects.toThrow("not found");
  await expect(ana.as.mutation(api.tools.remove, { toolId })).rejects.toThrow("approved loan");
  await ana.as.mutation(api.loans.markReturned, { loanId });
  await expect(ana.as.mutation(api.loans.markReturned, { loanId })).rejects.toThrow("already returned");
});

test("admin powers are refused to users", async () => {
  const { ana, ben, cleo, toolId } = await setup();
  for (const call of [
    () => ben.as.query(api.loans.listAll, {}),
    () => ben.as.query(api.users.list, {}),
    () => ben.as.query(api.automation.problems, {}),
    () => ben.as.mutation(api.users.setTrusted, { userId: ben.id, trusted: true }),
  ]) await expect(call()).rejects.toThrow("Admins only");
  await cleo.as.mutation(api.users.setTrusted, { userId: ana.id, trusted: true });
  expect((await ben.as.query(api.tools.list, {}))[0].trustedLender).toBe(true);
  await cleo.as.mutation(api.tools.remove, { toolId });
  expect(await ben.as.query(api.tools.list, {})).toEqual([]);
});

test("dates are validated and a tool cannot be lent twice", async () => {
  const { ana, ben, cleo, ask } = await setup();
  await expect(ask(ben, "2027-02-30", "2027-03-02")).rejects.toThrow("valid dates");
  await expect(ask(ben, "2027-01-09", "2027-01-12")).rejects.toThrow("past");
  await expect(ask(ben, "2027-01-11", "2027-02-20")).rejects.toThrow("30 days");
  const first = await ask(ben, "2027-01-10", "2027-01-12");
  const second = await ask(cleo, "2027-01-12", "2027-01-14");
  await ana.as.mutation(api.loans.decide, { loanId: first, approve: true });
  await expect(ana.as.mutation(api.loans.decide, { loanId: second, approve: true })).rejects.toThrow("already lent");
  await cleo.as.mutation(api.loans.cancel, { loanId: second });
  expect((await ben.as.query(api.tools.list, {}))[0].available).toBe(false);
  vi.setSystemTime(new Date("2027-01-20T12:00:00Z")); // overdue: still held
  await expect(ask(cleo, "2027-01-25", "2027-01-26")).rejects.toThrow("already lent");
});

test("webhook is signed and carries only the needed fields", async () => {
  const { ben, ask, settle } = await setup();
  const loanId = await ask(ben, "2027-01-11", "2027-01-12");
  await settle();
  expect(n8n).toHaveBeenCalledTimes(1);
  const token = n8n.mock.calls[0][1].headers.Authorization.slice(7);
  vi.setSystemTime(new Date("2027-01-10T12:00:01Z"));
  const claims = await verifyJwt(TO_N8N, "n8n:loan-event", token);
  expect(Object.keys(claims!).sort()).toEqual(["aud", "endDate", "eventKey", "exp", "iat", "loanStatus", "recipientName", "startDate", "toolName"]);
  expect(claims).toMatchObject({ eventKey: `loan:${loanId}:pending`, recipientName: "Ana" });
});

test("a dead n8n is retried five times, then shown to admins", async () => {
  const { ben, cleo, ask, settle } = await setup();
  n8n.mockImplementation(async () => new Response("", { status: 503 }));
  await ask(ben, "2027-01-11", "2027-01-12");
  await settle();
  expect(n8n).toHaveBeenCalledTimes(5);
  expect((await cleo.as.query(api.automation.problems, {}))[0].title).toBe("Notification not delivered");
});

test("an accepted but unfinished notification is sent again by the sweep", async () => {
  const { t, ben, ask, settle } = await setup();
  await ask(ben, "2027-01-11", "2027-01-12");
  await settle();
  vi.setSystemTime(Date.now() + 16 * 60_000);
  await t.mutation(internal.automation.sweep, {});
  await settle();
  expect(n8n).toHaveBeenCalledTimes(2);
});

test("bad signatures are rejected", async () => {
  const { t, post } = await setup();
  expect((await post("overdue", {}, "c".repeat(40))).status).toBe(401);
  expect((await post("overdue", {}, TO_CONVEX, "convex:claim")).status).toBe(401);
  expect((await post("claim", {})).status).toBe(400);
  expect((await t.fetch("/automation/overdue", { method: "POST" })).status).toBe(401);
  const token = await signJwt(TO_CONVEX, "convex:overdue", {});
  const unsigned = `${btoa('{"alg":"none"}').replace(/=/g, "")}.${token.split(".")[1]}.`;
  expect(await verifyJwt(TO_CONVEX, "convex:overdue", unsigned)).toBeNull();
  vi.setSystemTime(Date.now() + 6 * 60_000);
  expect(await verifyJwt(TO_CONVEX, "convex:overdue", token)).toBeNull();
});

test("one overdue reminder per loan per day, whatever is retried", async () => {
  const { ana, ben, ask, post } = await setup();
  const loanId = await ask(ben, "2027-01-10", "2027-01-11");
  await ana.as.mutation(api.loans.decide, { loanId, approve: true });
  vi.setSystemTime(new Date("2027-01-13T09:00:00Z"));
  const fetchDue = async () => (await (await post("overdue")).json()).loans;
  const [{ eventKey }] = await fetchDue();
  expect(await fetchDue()).toHaveLength(1); // fetching twice adds no row
  const claim = async (claimant: string) => (await (await post("claim", { eventKey, claimant })).json()).claimed;
  expect([await claim("run1"), await claim("run2"), await claim("run1")]).toEqual([true, false, true]);
  await post("complete", { eventKey, claimant: "run1" });
  await post("complete", { eventKey, claimant: "run1" });
  expect(await claim("run1")).toBe(false);
  expect(await fetchDue()).toEqual([]);
  const [loan] = await ben.as.query(api.loans.mine, { side: "borrowing" });
  expect(loan.activity.filter((e) => e.kind === "overdue_reminder")).toMatchObject([{ status: "sent" }]);
  vi.setSystemTime(new Date("2027-01-14T09:00:00Z"));
  expect(await fetchDue()).toHaveLength(1);
});

test("no reminder goes out if the tool came back in the meantime", async () => {
  const { ana, ben, ask, post } = await setup();
  const loanId = await ask(ben, "2027-01-10", "2027-01-11");
  await ana.as.mutation(api.loans.decide, { loanId, approve: true });
  vi.setSystemTime(new Date("2027-01-13T09:00:00Z"));
  const [{ eventKey }] = (await (await post("overdue")).json()).loans;
  await ana.as.mutation(api.loans.markReturned, { loanId });
  expect(await (await post("claim", { eventKey, claimant: "run1" })).json()).toEqual({ claimed: false });
});
