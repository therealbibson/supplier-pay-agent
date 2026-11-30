"use client";

import { useState } from "react";
import { useAccount } from "wagmi";
import { Header } from "@/components/Header";
import { BottomNav } from "@/components/BottomNav";
import { WalletBalances } from "@/components/WalletBalances";

/**
 * Home is the wallet itself, one fixed screen — no page scroll:
 * header, the balance card with the total and the per-coin list, then
 * the bottom tabs. Recent activity lives on History and the trust
 * note on How it works, so nothing here needs to scroll. Send lives
 * on its own screen (/send). Receive is a bottom sheet.
 */
export default function Home() {
  const [showReceive, setShowReceive] = useState(false);
  const [copied, setCopied] = useState(false);
  const { address, isConnected } = useAccount();

  async function copyAddress() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable — the address is still shown to copy by hand.
    }
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-white text-slate-800">
      <Header />

      <main className="mx-auto flex min-h-0 w-full max-w-lg flex-1 flex-col px-4 pt-4">
        {/* Send / Receive live inside the balance card now, like
            MiniPay's Add cash / Withdraw pills. */}
        <WalletBalances onReceive={() => setShowReceive(true)} />
      </main>

      <BottomNav />

      {/* Receive is a bottom sheet, same language as the coin picker:
          backdrop, white sheet with rounded top corners, drag handle,
          close affordance, sliding up from the bottom. */}
      {showReceive && (
        <div
          className="fixed inset-0 z-50"
          role="dialog"
          aria-modal="true"
          aria-label="Receive on Celo"
        >
          <button
            type="button"
            aria-label="Close receive"
            onClick={() => setShowReceive(false)}
            className="absolute inset-0 cursor-default bg-black/50"
          />
          <div className="animate-slide-up absolute inset-x-0 bottom-0 mx-auto w-full max-w-lg rounded-t-3xl bg-white p-4 pb-6 shadow-2xl">
            <div className="mx-auto h-1.5 w-10 rounded-full bg-slate-200" />
            <div className="mt-3 flex items-center justify-between px-1">
              <h2 className="text-base font-bold text-slate-800">
                Receive on Celo
              </h2>
              <button
                type="button"
                onClick={() => setShowReceive(false)}
                aria-label="Close"
                className="rounded-full p-2 text-slate-500 transition hover:bg-slate-100"
              >
                <svg
                  width={18}
                  height={18}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </div>
            <div className="px-1 pb-1 pt-2">
              {isConnected && address ? (
                <>
                  <p className="text-xs text-slate-500">
                    Share this address to receive stablecoins on Celo mainnet.
                  </p>
                  <p className="mt-3 break-all font-mono text-sm font-medium text-slate-800">
                    {address}
                  </p>
                  <button
                    type="button"
                    onClick={() => void copyAddress()}
                    className="mt-4 rounded-full bg-green-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-green-700"
                  >
                    {copied ? "Copied ✓" : "Copy address"}
                  </button>
                </>
              ) : (
                <p className="text-sm text-slate-500">
                  Connect your wallet above to see your receive address.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
