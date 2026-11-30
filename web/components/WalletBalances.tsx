"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAccount, usePublicClient } from "wagmi";
import { formatUnits } from "viem";
import { CELOSCAN, CHAIN, TOKENS } from "@/lib/config";
import { tokenBalance, tokenDecimals } from "@/lib/execute";
import { formatTokenAmount, formatTwoDecimals } from "@/lib/format";
import { previewQuote } from "@/lib/textile";
import { fetchTokenPriceUsd, usdValueFromPrice } from "@/lib/price";
import { COINS, CoinIcon, type CoinDef, type CoinKey } from "./CoinPicker";

function shortAddress(address: string) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

type BalanceCoin = CoinKey;

/**
 * Display-only preference, stored in localStorage so it sticks across
 * visits. It reveals nothing sensitive — just whether amounts are masked.
 */
const HIDE_KEY = "paybridge.hideBalances";

/**
 * Wallet balance card — rebuilt to look like MiniPay's balance card,
 * grounded in MiniPay's own home-screen image from minipay.xyz
 * (app-screen.webp, downloaded and viewed 26 Nov 2026):
 * - The exact green sampled from that card: #06955e (with soft
 *   lighter-green circles in the background, sampled #1da06f-ish,
 *   rendered as white at low opacity), large rounded corners.
 * - "Total" label, small white regular text at the top left; the big
 *   amount in white, very large and bold, left-aligned under it — the
 *   whole wallet's value in USD₮: every coin's balance converted to
 *   USD₮ (Textile preview first, CoinGecko price as fallback) and
 *   summed. A coin with no price from either source is left out.
 * - Send / Receive as outline pills INSIDE the card, below the amount,
 *   like MiniPay's Add cash / Withdraw pills: white border,
 *   translucent fill, white circle with a green arrow. Receive
 *   (money in, down arrow) first, Send (money out, up-right arrow)
 *   second, as in MiniPay.
 * - Balances list: under the card, a white card lists all eight coins
 *   with their real logos — each coin's own balance and what it is
 *   worth in USD₮ underneath it, highest value first like a normal
 *   wallet (zero balances last). The coin picker is gone: there is no
 *   selected coin any more, the card always shows the total.
 * - Hide/show: there is no eye icon — tapping the big balance number
 *   itself toggles between the amount and "••••••", with a small hint
 *   underneath so the action is discoverable. The choice persists in
 *   localStorage, and the gas warning stays hidden while masked.
 * - Amounts are shown with 2–4 decimal places (see lib/format.ts),
 *   sign only (e.g. "$10.00", "₦72,214.83") — no trailing currency
 *   code; each row shows which coin it is. Hidden amounts show sign
 *   + dots only (e.g. "$ ••••••").
 * - The big balance is already in USD₮, so there is no equivalent
 *   line under it any more. Each row in the Balances list shows its
 *   own "≈ $X.XX" value instead; a coin with no price shows "—".
 *   Hidden balances mask the total and every row together.
 * - Type: Inter, loaded self-hosted via next/font/google in
 *   app/layout.tsx (CSS variable --font-inter, wired to --font-sans in
 *   globals.css). MiniPay's exact font family could not be identified
 *   from any public source, so Inter stands in. The card applies it
 *   explicitly via font-sans so the card's type stays Inter even if
 *   the app default ever changes; amounts use tabular figures so
 *   digits line up.
 * - Gated on connection: before the user connects, the card shows a
 *   neutral state — "Total" label, a muted "—" where the balance goes,
 *   and the coin selector row at the bottom — with no instruction text
 *   and no chain call made.
 */
export function WalletBalances({ onReceive }: { onReceive: () => void }) {
  const { address, isConnected } = useAccount();
  const publicClient = usePublicClient();
  const [hidden, setHidden] = useState(false);
  const [balances, setBalances] =
    useState<Partial<Record<BalanceCoin, bigint | null>>>({});
  const [decimals, setDecimals] =
    useState<Partial<Record<BalanceCoin, number>>>({});

  // Load display preferences on the client (defaults render on the server,
  // so there is no hydration mismatch).
  useEffect(() => {
    try {
      if (window.localStorage.getItem(HIDE_KEY) === "1") setHidden(true);
    } catch {
      // Storage unavailable (private mode, etc.) — defaults stand.
    }
  }, []);

  function toggleHidden() {
    const next = !hidden;
    setHidden(next);
    try {
      window.localStorage.setItem(HIDE_KEY, next ? "1" : "0");
    } catch {
      // Ignore storage failures.
    }
  }

  // Balances + decimals, read on-chain from the connected wallet.
  // Gated on address: nothing is fetched before the user connects.
  useEffect(() => {
    if (!publicClient || !address) {
      setBalances({});
      setDecimals({});
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const tokenCoins = COINS.filter(
          (c): c is CoinDef & { token: keyof typeof TOKENS } => !!c.token,
        );
        const [decList, balList, celoBal] = await Promise.all([
          Promise.all(
            tokenCoins.map((c) =>
              tokenDecimals(publicClient, TOKENS[c.token]).catch(() => null),
            ),
          ),
          Promise.all(
            tokenCoins.map((c) =>
              tokenBalance(publicClient, TOKENS[c.token], address).catch(
                () => null,
              ),
            ),
          ),
          publicClient.getBalance({ address }).catch(() => null),
        ]);
        if (cancelled) return;
        const d: Partial<Record<BalanceCoin, number>> = { CELO: 18 };
        const b: Partial<Record<BalanceCoin, bigint | null>> = {
          CELO: celoBal,
        };
        tokenCoins.forEach((c, i) => {
          if (decList[i] !== null) d[c.key] = decList[i] as number;
          b[c.key] = balList[i];
        });
        setDecimals(d);
        setBalances(b);
      } catch {
        // Balances are a display convenience; the pay flow re-checks.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [publicClient, address]);

  const celoBalance = balances.CELO ?? null;

  // USDT value of every coin's balance (6-decimal units, like USD₮) —
  // the total at the top of the card is their sum, and each coin's row
  // in the list below shows its own value. Primary source is the app's
  // own Textile preview: sell the full balance of the coin for USD₮
  // (the real swap value). When Textile has no quote — CELO cannot be
  // sold through a quote at all (its preview answers no_quote), and
  // wBRL/wARS/wMXN/wCOP makers are often offline — it falls back to
  // the CoinGecko market price via /api/price (lib/price.ts). The
  // fallback is only fetched when the preview returned no quote, never
  // alongside it. Coins run one after another so Textile is not hit
  // with seven quotes at once; values fill in progressively as they
  // arrive. A coin with no price from either source is left out of
  // the total (its row shows "—" for the value), never a placeholder,
  // zero, or broken value. A stale reply for an old wallet is dropped
  // via the request id.
  const [coinUsd, setCoinUsd] =
    useState<Partial<Record<BalanceCoin, bigint>>>({});
  const usdReqRef = useRef(0);
  const usdtDecimals = decimals["USD_T"];

  useEffect(() => {
    if (!isConnected || !address || usdtDecimals === undefined) {
      usdReqRef.current += 1; // invalidate any in-flight fetch
      setCoinUsd({});
      return;
    }
    if (Object.keys(balances).length === 0) {
      // Balances not loaded yet (or just cleared on disconnect) —
      // drop any values from the previous wallet.
      usdReqRef.current += 1;
      setCoinUsd({});
      return;
    }
    const reqId = ++usdReqRef.current;
    void (async () => {
      const next: Partial<Record<BalanceCoin, bigint>> = {};
      for (const c of COINS) {
        if (usdReqRef.current !== reqId) return; // stale run
        const bal = balances[c.key];
        const dec = decimals[c.key];
        if (bal === null || bal === undefined || dec === undefined) continue;
        if (bal === 0n) {
          next[c.key] = 0n;
          setCoinUsd({ ...next });
          continue;
        }
        if (c.key === "USD_T") {
          next[c.key] = bal;
          setCoinUsd({ ...next });
          continue;
        }
        // Primary: the real swap value from Textile.
        let value: bigint | null = null;
        if (c.token) {
          try {
            const p = await previewQuote({
              chainId: CHAIN.id,
              sellToken: TOKENS[c.token],
              buyToken: TOKENS.USD_T,
              sellAmount: bal.toString(),
            });
            if (usdReqRef.current !== reqId) return;
            if (p && BigInt(p.buyAmount) > 0n) value = BigInt(p.buyAmount);
          } catch {
            if (usdReqRef.current !== reqId) return;
            // Fall through to the price fallback below.
          }
        }
        // Fallback: market price (CoinGecko via /api/price) — covers
        // CELO (no Textile quote for selling it) and coins whose
        // makers are offline.
        if (value === null) {
          try {
            const price = await fetchTokenPriceUsd(
              c.token ? { address: TOKENS[c.token] } : { coin: "CELO" },
            );
            if (usdReqRef.current !== reqId) return;
            if (price !== null) {
              const v = usdValueFromPrice(bal, dec, price);
              if (v > 0n) value = v;
            }
          } catch {
            if (usdReqRef.current !== reqId) return;
            // No price — the coin is left out of the total.
          }
        }
        if (value !== null) {
          next[c.key] = value;
          setCoinUsd({ ...next });
        }
      }
      if (usdReqRef.current !== reqId) return;
      setCoinUsd(next);
    })();
  }, [isConnected, address, balances, decimals, usdtDecimals]);

  // The big number: the whole wallet's value in USD₮ (6-decimal units),
  // the sum of every coin's USDT value. "—" while balances or the first
  // value are still loading; a coin with no price is left out.
  const balancesLoaded = Object.keys(balances).length > 0;
  const anyValueKnown = Object.keys(coinUsd).length > 0;
  let totalUsd = 0n;
  for (const c of COINS) {
    const v = coinUsd[c.key];
    if (v !== undefined) totalUsd += v;
  }
  // Balances list order, like a normal wallet: highest USDT value
  // first, zero balances last; a coin with no price yet sits after
  // the valued ones.
  const sortedCoins = [...COINS].sort((a, b) => {
    const va = coinUsd[a.key];
    const vb = coinUsd[b.key];
    if (va === undefined && vb === undefined) return 0;
    if (va === undefined) return 1;
    if (vb === undefined) return -1;
    return vb > va ? 1 : vb < va ? -1 : 0;
  });
  function formatTotal(): string {
    if (hidden) return "$ ••••••";
    if (!balancesLoaded || !anyValueKnown) return "—";
    return `$${formatTwoDecimals(formatUnits(totalUsd, usdtDecimals ?? 6))}`;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <section className="relative shrink-0 overflow-hidden rounded-[28px] bg-[#06955e] p-5 font-sans text-white shadow-md">
        {/* MiniPay's card has soft lighter-green circles in the
            background — one top-left behind the label, one
            bottom-right. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -left-20 -top-28 h-64 w-64 rounded-full bg-white/[0.07]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 -right-12 h-56 w-56 rounded-full bg-white/[0.07]"
        />
        <div className="relative">
        <div className="flex items-start justify-between gap-3">
          <p className="text-base font-normal text-white">Total</p>
          {isConnected && address && (
            <a
              href={`${CELOSCAN}/address/${address}`}
              target="_blank"
              rel="noopener"
              className="font-mono text-xs text-white/80 underline hover:text-white"
            >
              {shortAddress(address)} ↗
            </a>
          )}
        </div>

        {isConnected && address ? (
          <>
            {/* The total itself is the hide/show toggle — no eye icon. */}
            <button
              type="button"
              onClick={toggleHidden}
              aria-label={
                hidden
                  ? "Total balance hidden. Tap to show total balance."
                  : `Total balance ${formatTotal()}. Tap to hide balance.`
              }
              title={hidden ? "Tap to show balance" : "Tap to hide balance"}
              className="mt-2 block cursor-pointer rounded-lg text-left text-4xl font-bold leading-none tracking-tight tabular-nums focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
            >
              {formatTotal()}
            </button>
            <p className="mt-2 text-xs text-white/70">
              {hidden ? "Tap balance to show" : "Tap balance to hide"}
            </p>

            {!hidden && celoBalance !== null && celoBalance === 0n && (
              <p className="mt-3 rounded-xl bg-[#047857] px-3 py-2 text-xs text-white/90">
                Your CELO balance is 0 — you need a little CELO to pay for gas
                before you can send anything.
              </p>
            )}
          </>
        ) : (
          /* Neutral pre-connect state: a muted dash, no instruction text. */
          <p className="mt-2 text-4xl font-bold leading-none tracking-tight tabular-nums text-white/60">
            —
          </p>
        )}

        {/* Send / Receive / Swap — inside the card, like MiniPay's Add cash /
            Withdraw pills: white outline, translucent fill, white
            circle with a green arrow. Receive (money in) first,
            Send (money out) second, as in MiniPay, then Swap — its own
            screen, for swapping your own coins (no supplier). */}
        <div className="mt-4 grid grid-cols-3 gap-3">
          <button
            type="button"
            onClick={onReceive}
            className="flex items-center justify-center gap-2 rounded-full border border-white/60 bg-white/10 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-white/20"
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white text-[#06955e]">
              <svg
                width={14}
                height={14}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={3}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 5v14" />
                <path d="m19 12-7 7-7-7" />
              </svg>
            </span>
            Receive
          </button>
          <Link
            href="/send"
            className="flex items-center justify-center gap-2 rounded-full border border-white/60 bg-white/10 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-white/20"
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white text-[#06955e]">
              <svg
                width={14}
                height={14}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={3}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M7 17 17 7" />
                <path d="M7 7h10v10" />
              </svg>
            </span>
            Send
          </Link>
          <Link
            href="/swap"
            className="flex items-center justify-center gap-2 rounded-full border border-white/60 bg-white/10 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-white/20"
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white text-[#06955e]">
              <svg
                width={14}
                height={14}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={3}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M7 4v13" />
                <path d="m4 14 3 3 3-3" />
                <path d="M17 20V7" />
                <path d="m14 10 3-3 3 3" />
              </svg>
            </span>
            Swap
          </Link>
        </div>

        </div>
      </section>

      {/* Per-coin balances, under the total: every coin with its own
          balance and what it is worth in USD₮. The list is the screen's
          flexible region — on a normal phone all eight rows fit; on a
          short screen it scrolls inside itself while the card and the
          tabs stay put. Rows show "—" while their balance or price is
          still loading, and all amounts mask together with the total. */}
      {isConnected && address && (
        <section className="mt-3 flex min-h-0 flex-1 flex-col rounded-[28px] border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="shrink-0 text-sm font-bold text-slate-800">Balances</h2>
          <ul className="mt-2 min-h-0 flex-1 divide-y divide-slate-100 overflow-y-auto">
            {sortedCoins.map((c) => {
              const bal = balances[c.key] ?? null;
              const dec = decimals[c.key];
              const usd = coinUsd[c.key];
              return (
                <li
                  key={c.key}
                  className="flex items-center gap-3 py-2 first:pt-0 last:pb-0"
                >
                  <CoinIcon coin={c} size={32} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-slate-800">
                      {c.symbol}
                    </span>
                    <span className="block truncate text-xs text-slate-500">
                      {c.name}
                    </span>
                  </span>
                  <span className="text-right">
                    <span className="block text-sm font-semibold tabular-nums text-slate-800">
                      {hidden
                        ? "••••••"
                        : bal === null || bal === undefined || dec === undefined
                          ? "—"
                          : `${c.prefix}${formatTokenAmount(bal, dec)}`}
                    </span>
                    <span className="block text-xs tabular-nums text-slate-500">
                      {hidden
                        ? "••••••"
                        : usd === undefined
                          ? "—"
                          : usdtDecimals !== undefined
                            ? `≈ $${formatTwoDecimals(formatUnits(usd, usdtDecimals))}`
                            : "—"}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
