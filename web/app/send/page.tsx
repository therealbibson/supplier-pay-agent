"use client";

import { useRouter } from "next/navigation";
import { ConnectWallet } from "@/components/ConnectWallet";
import { BottomNav } from "@/components/BottomNav";
import { PayFlow } from "@/components/PayFlow";

/**
 * Send is its own screen, MiniPay-style: a back arrow to the wallet and a
 * "Send payment" title. The bottom tabs are shown here too, like every
 * screen. One fixed screen, no page scroll — the form area is
 * the flexible region and scrolls inside itself only if the confirm
 * panel makes it taller than the viewport.
 *
 * Motion: the screen slides up from the bottom of the viewport on
 * entry (~300ms, ease-out). There is deliberately no slide-down exit
 * animation: the exit was driven by component state, and the router
 * cache kept that state, so reopening Send could restore the screen
 * slid down below the viewport — blank, with the form only reachable
 * by scrolling. Leaving is instant instead, and the screen always
 * shows.
 */
export default function SendPage() {
  const router = useRouter();

  function goBack() {
    router.push("/");
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-white text-slate-800 animate-slide-up">
      <main className="mx-auto flex min-h-0 w-full max-w-lg flex-1 flex-col px-4 pt-4">
        {/* Title can shrink and truncate so the row always fits at 360px:
            back arrow and Connect button stay intact, nothing is cut off
            on the right. */}
        <div className="flex shrink-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={goBack}
              aria-label="Back to wallet"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-slate-700 transition hover:bg-slate-100"
            >
              <svg
                width={22}
                height={22}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="19" y1="12" x2="5" y2="12" />
                <polyline points="12 19 5 12 12 5" />
              </svg>
            </button>
            <h1 className="min-w-0 truncate text-xl font-bold text-slate-800">Send payment</h1>
          </div>
          <div className="shrink-0">
            <ConnectWallet />
          </div>
        </div>

        <div className="mt-4 min-h-0 flex-1 overflow-y-auto pb-4">
          <PayFlow onBackToWallet={goBack} />
        </div>
      </main>

      <BottomNav />
    </div>
  );
}
