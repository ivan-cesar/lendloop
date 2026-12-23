"use client";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@convex/_generated/api";
import { List, useAction } from "./ui";

type Loan = FunctionReturnType<typeof api.loans.mine>[number];

const formatDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function ago(time: number) {
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60_000));
  const format = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  if (minutes < 1) return "just now";
  if (minutes < 60) return format.format(-minutes, "minute");
  if (minutes < 1440) return format.format(-Math.round(minutes / 60), "hour");
  return format.format(-Math.round(minutes / 1440), "day");
}

function activityText(event: Loan["activity"][number]) {
  const what = event.kind === "overdue_reminder" ? "Reminder" : `Notice (${event.loanStatus})`;
  if (event.status === "sent") return `${what} sent ${ago(event.updatedAt)}`;
  if (event.status === "failed") return `${what} could not be sent`;
  if (event.status === "skipped") return `${what} not needed`;
  return `${what} on its way`;
}

function LoanRow({ loan, view }: { loan: Loan; view: "borrowing" | "lending" | "admin" }) {
  const decide = useMutation(api.loans.decide);
  const cancel = useMutation(api.loans.cancel);
  const markReturned = useMutation(api.loans.markReturned);
  const { run, busy, error } = useAction();
  const loanId = loan._id;
  const who = { borrowing: `From ${loan.ownerName}`, lending: `For ${loan.borrowerName}`, admin: `${loan.ownerName} to ${loan.borrowerName}` }[view];
  return (
    <li>
      <div className="row">
        <div>
          <h3>{loan.toolName} <span className={loan.overdue ? "tag bad" : loan.status === "approved" ? "tag ok" : "tag"}>{loan.overdue ? "overdue" : loan.status}</span></h3>
          <p>{who}, {formatDate(loan.startDate)} to {formatDate(loan.endDate)}</p>
          {loan.activity.length > 0 && <ul className="activity">{loan.activity.map((event) => <li key={event._id}>{activityText(event)}</li>)}</ul>}
        </div>
        <div className="actions">
          {view === "lending" && loan.status === "pending" && <>
            <button className="primary" disabled={busy} onClick={() => run(() => decide({ loanId, approve: true }))}>Approve</button>
            <button disabled={busy} onClick={() => run(() => decide({ loanId, approve: false }))}>Decline</button></>}
          {view === "lending" && loan.status === "approved" &&
            <button className="primary" disabled={busy} onClick={() => run(() => markReturned({ loanId }))}>Mark as returned</button>}
          {view === "borrowing" && loan.status === "pending" &&
            <button disabled={busy} onClick={() => run(() => cancel({ loanId }))}>Cancel request</button>}
        </div>
      </div>
      {error}
    </li>
  );
}

export function MyLoans({ side }: { side: "borrowing" | "lending" }) {
  const loans = useQuery(api.loans.mine, { side });
  return (
    <>
      <div className="heading"><h2>{side === "borrowing" ? "My requests" : "Incoming requests"}</h2></div>
      <List items={loans} empty={side === "borrowing" ? "You have not asked for a tool yet." : "No one has asked for your tools yet."}>
        {(loan) => <LoanRow key={loan._id} loan={loan} view={side} />}</List>
    </>
  );
}

export function Admin() {
  const loans = useQuery(api.loans.listAll);
  const users = useQuery(api.users.list);
  const problems = useQuery(api.automation.problems);
  const setTrusted = useMutation(api.users.setTrusted);
  const { run, busy, error } = useAction();
  return (
    <>
      <div className="heading"><h2>Automation problems</h2></div>
      <List items={problems} empty="No failed runs.">
        {(p) => <li key={p._id}><h3>{p.title}</h3><p className="quiet">{p.detail} {ago(p.at)}</p></li>}</List>
      <div className="heading"><h2>Neighbors</h2></div>
      {error}
      <List items={users} empty="No one has signed in yet.">
        {(user) => <li key={user._id} className="row"><h3>{user.name} {user.trustedLender && <span className="tag gold">Trusted Lender</span>}</h3>
          <button disabled={busy} onClick={() => run(() => setTrusted({ userId: user._id, trusted: !user.trustedLender }))}>
            {user.trustedLender ? "Remove Trusted Lender" : "Mark as Trusted Lender"}</button></li>}</List>
      <div className="heading"><h2>All loans</h2></div>
      <List items={loans} empty="No loans yet.">{(loan) => <LoanRow key={loan._id} loan={loan} view="admin" />}</List>
    </>
  );
}
