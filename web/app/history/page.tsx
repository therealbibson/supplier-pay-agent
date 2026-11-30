"use client";

import { useAccount } from "wagmi";
import { Header } from "@/components/Header";
import { BottomNav } from "@/components/BottomNav";
import { HistoryList } from "@/components/HistoryList";

/**
 * History — one fixed screen: header, title, then the transaction list
 * scrolling inside its own area while the header and tabs stay put.
 * The connected wallet's real on-chain history, synced live from Celo
 * via Blockscout. Not a placeholder: every entry comes from the chain,
 * with a Celoscan link.
 */
export default function HistoryPage() {
  const { address } = useAccount();
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-white text-slate-800">
      <Header />

      <main className="mx-auto flex min-h-0 w-full max-w-lg flex-1 flex-col px-4 pt-6">
        <h1 className="shrink-0 text-2xl font-extrabold tracking-tight">History</h1>
        <p className="mt-1 shrink-0 text-sm text-slate-500">
          Live from Celo — every transaction for your connected wallet,
          newest first. PayBridge swaps and payouts are marked.
        </p>
        <div className="mt-5 min-h-0 flex-1 overflow-y-auto pb-4">
          <HistoryList address={address} />
        </div>
      </main>

      <BottomNav />
    </div>
  );
}
