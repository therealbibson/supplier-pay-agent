import { Header } from "@/components/Header";
import { BottomNav } from "@/components/BottomNav";
import {
  AGENT_WALLET,
  ATTRIBUTION_TAG,
  CELOSCAN,
  ERC8004_AGENT_ID,
  GITHUB_REPO,
  SELF_AGENT_ID,
} from "@/lib/config";

/**
 * How it works — one fixed screen: the 3 steps, the live proof and the
 * safety note, condensed so it fits without scrolling on a normal
 * phone (the content scrolls inside itself only on a short screen).
 * The trust note from the home screen lives here now: non-custodial,
 * keys never leave the wallet.
 */
export default function HowItWorks() {
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-white text-slate-800">
      <Header />

      <main className="mx-auto min-h-0 w-full max-w-lg flex-1 overflow-y-auto px-4 pb-4 pt-6">
        <p className="text-xs font-semibold uppercase tracking-widest text-green-600">
          Celo · Agents Open for Business — Stablecoin Corridors
        </p>
        <h1 className="mt-2 text-2xl font-extrabold tracking-tight">
          How PayBridge works
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          PayBridge gets a Textile FX quote and pays an overseas supplier in
          their local stablecoin on Celo. You pay from your own wallet — no
          account, no deposit, no middleman holding your money.
        </p>

        <ol className="mt-5 space-y-3">
          <li className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-green-600 text-xs font-extrabold text-white">
              1
            </span>
            <div>
              <h2 className="text-sm font-bold">Get a quote</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-slate-600">
                Textile FX quotes USD₮ → cNGN and other corridors — what you
                pay, what the supplier gets, and the fee, before anything moves.
              </p>
            </div>
          </li>
          <li className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-green-600 text-xs font-extrabold text-white">
              2
            </span>
            <div>
              <h2 className="text-sm font-bold">Swap on Celo</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-slate-600">
                The swap runs on Celo mainnet with the attribution tag
                on-chain. You approve it in your wallet — nothing happens
                without your say-so.
              </p>
            </div>
          </li>
          <li className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-green-600 text-xs font-extrabold text-white">
              3
            </span>
            <div>
              <h2 className="text-sm font-bold">Supplier paid</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-slate-600">
                The supplier receives payment in their local stablecoin, and
                every transaction is visible on Celoscan.
              </p>
            </div>
          </li>
        </ol>
        <p className="mt-3 text-xs text-slate-500">
          Corridors: USD₮ ↔ cNGN, IDRX, wBRL, wARS, wMXN, wCOP.
        </p>

        <h2 className="mt-5 text-base font-extrabold tracking-tight">
          Live proof
        </h2>
        <div className="mt-2 rounded-2xl border border-slate-200 bg-white px-4 py-1 text-sm shadow-sm">
          <p className="flex items-center justify-between gap-2 border-b border-slate-100 py-2">
            <span className="font-semibold text-slate-500">ERC-8004 Agent ID</span>
            <span className="flex items-center gap-2">
              <span className="font-semibold">{ERC8004_AGENT_ID}</span>
              <a
                href={`${CELOSCAN}/tx/0x2c0f3c3d89ff1fd26eef5d3e770abe748b8085520b18b6c0c12c52ce7977991d`}
                target="_blank"
                rel="noopener"
                className="text-xs font-medium text-green-700 hover:underline"
              >
                View ↗
              </a>
            </span>
          </p>
          <p className="flex items-center justify-between gap-2 border-b border-slate-100 py-2">
            <span className="font-semibold text-slate-500">Self Agent ID</span>
            <span className="flex items-center gap-2">
              <span className="font-semibold">{SELF_AGENT_ID}</span>
              <a
                href={`${CELOSCAN}/token/0xaC3DF9ABf80d0F5c020C06B04Cced27763355944?a=219`}
                target="_blank"
                rel="noopener"
                className="text-xs font-medium text-green-700 hover:underline"
              >
                View ↗
              </a>
            </span>
          </p>
          <p className="flex items-center justify-between gap-2 py-2">
            <span className="font-semibold text-slate-500">Attribution Tag</span>
            <code className="font-mono text-xs font-medium">{ATTRIBUTION_TAG}</code>
          </p>
        </div>

        <h2 className="mt-5 text-base font-extrabold tracking-tight">
          Is PayBridge safe?
        </h2>
        <div className="mt-2 rounded-2xl border border-green-600 bg-green-50 p-4 text-xs leading-relaxed text-slate-600 shadow-sm">
          <p>
            <strong className="text-slate-800">
              Non-custodial — your keys never leave your wallet.
            </strong>{" "}
            PayBridge never asks for your seed phrase, private key or any
            password. Connecting only shares your public address.
          </p>
          <p className="mt-2">
            <strong className="text-slate-800">
              Every step asks you first.
            </strong>{" "}
            The approval, the swap and the payout each open a confirmation in
            your wallet. If anything looks wrong, reject it — nothing is sent.
          </p>
          <p className="mt-2">
            Don&apos;t take our word for it — read the code:{" "}
            <a
              href={`https://github.com/${GITHUB_REPO}`}
              target="_blank"
              rel="noopener"
              className="font-medium text-green-700 hover:underline"
            >
              github.com/{GITHUB_REPO} ↗
            </a>
          </p>
          <p className="mt-2 font-mono text-[11px] break-all text-slate-500">
            Agent wallet: {AGENT_WALLET}
          </p>
        </div>
      </main>

      <BottomNav />
    </div>
  );
}
