"use client";
import { UserButton } from "@clerk/nextjs";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@convex/_generated/api";
import { Admin, MyLoans } from "@/components/Loans";
import { Board, MyListings } from "@/components/Tools";

const TABS = ["All tools", "My listings", "My requests", "Incoming requests", "Admin"] as const;

export default function App() {
  const { isAuthenticated } = useConvexAuth();
  const store = useMutation(api.users.store);
  const me = useQuery(api.users.me, isAuthenticated ? {} : "skip");
  const [tab, setTab] = useState<(typeof TABS)[number]>("All tools");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (isAuthenticated) store().catch(() => setFailed(true));
  }, [isAuthenticated, store]);

  const isAdmin = me?.role === "admin";
  return (
    <main className="page">
      <header className="bar"><Link className="logo" href="/">LendLoop</Link><UserButton /></header>
      {!me ? <p className="quiet">{failed ? "We could not open your account. Please reload the page." : "Opening the board…"}</p> : <>
        <nav className="tabs" aria-label="Views">
          {TABS.filter((name) => name !== "Admin" || isAdmin).map((name) =>
            <button key={name} aria-current={tab === name ? "page" : undefined} onClick={() => setTab(name)}>{name}</button>)}
        </nav>
        {tab === "All tools" && <Board isAdmin={isAdmin} />}
        {tab === "My listings" && <MyListings />}
        {tab === "My requests" && <MyLoans side="borrowing" />}
        {tab === "Incoming requests" && <MyLoans side="lending" />}
        {tab === "Admin" && isAdmin && <Admin />}
      </>}
    </main>
  );
}
