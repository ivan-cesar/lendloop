"use client";
import { ConvexError } from "convex/values";
import { useState, type ReactNode } from "react";

/** Runs a mutation, blocks double clicks and turns failures into a readable message. */
export function useAction() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await action();
      return true;
    } catch (e) {
      setError(e instanceof ConvexError ? String(e.data) : "Something went wrong. Please try again.");
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, error: error && <p className="error" role="alert">{error}</p> };
}

export function List<T>({ items, empty, children }: { items: T[] | undefined; empty: string; children: (item: T) => ReactNode }) {
  if (!items) return <p className="quiet">Loading…</p>;
  if (items.length === 0) return <p className="quiet">{empty}</p>;
  return <ul className="rows">{items.map(children)}</ul>;
}
