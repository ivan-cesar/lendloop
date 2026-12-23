"use client";
import { Show, SignInButton } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import Link from "next/link";
import { api } from "@convex/_generated/api";

export default function Home() {
  const tools = useQuery(api.tools.listPublic);
  return (
    <main className="page">
      <header className="bar"><span className="logo">LendLoop</span></header>
      <section className="hero">
        <h1>Borrow what you need. Lend what you don’t.</h1>
        <p>A tool board for the neighborhood. Ask for a drill on Friday, bring it back on Sunday.</p>
        <Show when="signed-out">
          <SignInButton mode="modal" forceRedirectUrl="/app"><button className="primary">Sign in to lend or borrow</button></SignInButton>
        </Show>
        <Show when="signed-in"><Link className="button primary" href="/app">Open the board</Link></Show>
      </section>
      <section aria-labelledby="available">
        <h2 id="available">On the board</h2>
        {tools === undefined && <p className="quiet">Loading tools…</p>}
        {tools?.length === 0 && <p className="quiet">No tools yet. Sign in and list the first one.</p>}
        <ul className="pegs">{tools?.map((tool, i) => <li key={i}><strong>{tool.name}</strong><span>{tool.category}</span></li>)}</ul>
      </section>
    </main>
  );
}
