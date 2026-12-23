"use client";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState, type FormEvent } from "react";
import { api } from "@convex/_generated/api";
import { List, useAction } from "./ui";

type Tool = FunctionReturnType<typeof api.tools.list>[number];
const CATEGORIES: Tool["category"][] = ["power tools", "hand tools", "garden", "kitchen", "camping", "other"];
const CONDITIONS: Tool["condition"][] = ["like new", "good", "worn"];

function ToolForm({ tool, onDone }: { tool?: Tool; onDone: () => void }) {
  const create = useMutation(api.tools.create);
  const update = useMutation(api.tools.update);
  const { run, busy, error } = useAction();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const fields = {
      name: String(data.get("name")), description: String(data.get("description")),
      category: data.get("category") as Tool["category"], condition: data.get("condition") as Tool["condition"],
    };
    if (await run(() => (tool ? update({ toolId: tool._id, ...fields }) : create(fields)))) onDone();
  };
  return (
    <form className="panel" onSubmit={submit}>
      <label>Name<input name="name" required minLength={2} maxLength={60} defaultValue={tool?.name} /></label>
      <label>Category<select name="category" defaultValue={tool?.category}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
      <label>Condition<select name="condition" defaultValue={tool?.condition ?? "good"}>{CONDITIONS.map((c) => <option key={c}>{c}</option>)}</select></label>
      <label className="wide">Short description<textarea name="description" required maxLength={300} rows={2} defaultValue={tool?.description} /></label>
      {error}
      <div className="actions wide">
        <button className="primary" disabled={busy}>{tool ? "Save changes" : "List this tool"}</button>
        <button type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

function RequestForm({ tool, onDone }: { tool: Tool; onDone: (sent: boolean) => void }) {
  const request = useMutation(api.loans.request);
  const { run, busy, error } = useAction();
  const today = new Date().toISOString().slice(0, 10);
  const [startDate, setStart] = useState(today);
  const [endDate, setEnd] = useState(today);
  return (
    <form className="panel" onSubmit={async (event) => {
      event.preventDefault();
      if (await run(() => request({ toolId: tool._id, startDate, endDate }))) onDone(true);
    }}>
      <label>From<input type="date" required min={today} value={startDate}
        onChange={(e) => { setStart(e.target.value); if (e.target.value > endDate) setEnd(e.target.value); }} /></label>
      <label>Return by<input type="date" required min={startDate} value={endDate} onChange={(e) => setEnd(e.target.value)} /></label>
      {error}
      <div className="actions wide">
        <button className="primary" disabled={busy}>Send request</button>
        <button type="button" onClick={() => onDone(false)}>Cancel</button>
      </div>
    </form>
  );
}

function ToolRow({ tool, isAdmin }: { tool: Tool; isAdmin: boolean }) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const remove = useMutation(api.tools.remove);
  const { run, busy, error } = useAction();
  return (
    <li>
      <div className="row">
        <div>
          <h3>{tool.name} <span className={tool.available ? "tag ok" : "tag"}>{tool.available ? "Available" : "On loan"}</span></h3>
          <p>{tool.description}</p>
          <p className="quiet">{tool.category}, {tool.condition}. {tool.isMine ? "Your listing" : `Lent by ${tool.ownerName}`}
            {tool.trustedLender && <span className="tag gold">Trusted Lender</span>}</p>
        </div>
        <div className="actions">
          {!open && (tool.isMine
            ? <button onClick={() => setOpen(true)}>Edit</button>
            : <button className="primary" onClick={() => { setSent(false); setOpen(true); }}>Request</button>)}
          {(tool.isMine || isAdmin) && <button className="danger" disabled={busy}
            onClick={() => window.confirm(`Remove “${tool.name}” from the board?`) && run(() => remove({ toolId: tool._id }))}>Remove</button>}
        </div>
      </div>
      {error}
      {sent && <p className="quiet" role="status">Request sent. Follow it under “My requests”.</p>}
      {open && (tool.isMine ? <ToolForm tool={tool} onDone={() => setOpen(false)} />
        : <RequestForm tool={tool} onDone={(ok) => { setOpen(false); setSent(ok); }} />)}
    </li>
  );
}

export function Board({ isAdmin }: { isAdmin: boolean }) {
  const [category, setCategory] = useState<Tool["category"] | "">("");
  const tools = useQuery(api.tools.list, category ? { category } : {});
  return (
    <>
      <div className="heading"><h2>All tools</h2>
        <label className="inline">Category<select value={category} onChange={(e) => setCategory(e.target.value as typeof category)}>
          <option value="">All</option>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}
        </select></label></div>
      <List items={tools} empty="Nothing here yet. List a tool from “My listings”.">
        {(tool) => <ToolRow key={tool._id} tool={tool} isAdmin={isAdmin} />}</List>
    </>
  );
}

export function MyListings() {
  const tools = useQuery(api.tools.list, { mine: true });
  const [adding, setAdding] = useState(false);
  return (
    <>
      <div className="heading"><h2>My listings</h2>{!adding && <button className="primary" onClick={() => setAdding(true)}>List a tool</button>}</div>
      {adding && <ToolForm onDone={() => setAdding(false)} />}
      <List items={tools} empty="You have not listed a tool yet.">{(tool) => <ToolRow key={tool._id} tool={tool} isAdmin={false} />}</List>
    </>
  );
}
