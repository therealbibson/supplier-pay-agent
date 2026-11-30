"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { erc20Abi, formatUnits, parseUnits, type Address, type Hex } from "viem";
import { formatDecimalAmount, formatTokenAmount, truncateDecimalAmount } from "@/lib/format";
import {
  useAccount,
  useConnect,
  usePublicClient,
  useSignTypedData,
  useSwitchChain,
  useWalletClient,
} from "wagmi";
import { injected } from "wagmi/connectors";
import {
  ATTRIBUTION_TAG,
  CELO_TOKEN,
  CELOSCAN,
  CHAIN,
  TOKENS,
} from "@/lib/config";
import {
  CoinIcon,
  CoinPicker,
  COINS,
  SENDABLE_COINS,
  type CoinDef,
  type CoinKey,
} from "@/components/CoinPicker";
import {
  approveIfNeeded,
  executeSwap,
  getTaggedWalletClient,
  tokenBalance,
  tokenDecimals,
  verifyAttribution,
} from "@/lib/execute";
import {
  getRfqStatus,
  newTakerControlNonce,
  previewQuote,
  requestFirmQuote,
  submitTx,
  TAKER_CONTROL_DOMAIN,
  TAKER_CONTROL_TYPES,
  type PreviewQuote,
  type RfqResponse,
} from "@/lib/textile";

type Stage = "form" | "preview" | "confirm" | "executing" | "done";
type ExecStep = "approving" | "swapping" | "confirming" | "done";

interface TxHashes {
  approvalReset?: Hex;
  approval?: Hex;
  swap?: Hex;
}

function friendlyError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/rejected|denied|user cancelled/i.test(message)) {
    return "You rejected the request in your wallet. Nothing was sent.";
  }
  if (/timeout|timed out/i.test(message)) {
    return "The request timed out — please try again.";
  }
  if (/insufficient/i.test(message)) {
    return message;
  }
  return message.length > 220 ? `${message.slice(0, 220)}…` : message;
}

function TxLink({ hash, label }: { hash: Hex; label: string }) {
  return (
    <a
      href={`${CELOSCAN}/tx/${hash}`}
      target="_blank"
      rel="noopener"
      className="font-mono text-xs font-medium break-all text-green-700 hover:underline"
    >
      {label}: {hash.slice(0, 10)}…{hash.slice(-6)} ↗
    </a>
  );
}

/**
 * Any of the 7 stablecoins can be the pay currency and any (except the
 * pay one) can be the receive currency. CELO can also be received when
 * selling USD₮ — the CELO↔USD₮ corridor is live on Textile — but it
 * can never be the pay coin (no approval path for native CELO).
 * USD₮ is a valid receive currency when the send is a local coin —
 * cNGN→USD₮ quotes, but local→local pairs have no corridor at all.
 */
type FlowCurrency = keyof typeof TOKENS;

/** Persisted send-currency choice (display preference only). */
const SEND_CURRENCY_KEY = "paybridge.sendCurrency";

/** Last RFQ minimum Textile reported for a corridor (atomic sell units). */
const MIN_SELL_KEY = "paybridge.minSell";

function buildStepLabels(
  sellSymbol: string,
  buySymbol: string,
): Record<ExecStep, string> {
  return {
    approving: `Approve ${sellSymbol} spend`,
    swapping: `Swap ${sellSymbol} for ${buySymbol}`,
    confirming: "Confirm the swap filled",
    done: "Done",
  };
}

/**
 * Swap — its own screen, different from Send: no supplier, no invoice.
 * You swap your own coins (cNGN↔USD₮ and the other Textile corridors)
 * and the bought coins land in your own wallet. The swap itself is the
 * whole trade: approve → swap → confirm the fill. There is no payout
 * step — the send flow's payout is a separate transfer to a supplier,
 * which a self-swap doesn't need.
 */
export function SwapFlow({
  onSwapDone,
  onBackToWallet,
}: {
  /** Called once when a swap completes, so the history preview can refresh. */
  onSwapDone?: () => void;
  /**
   * Called instead of navigating home directly when the done panel's
   * "Back to wallet" is tapped — lets the hosting screen animate its
   * exit (e.g. slide back down) before leaving. Defaults to router.push("/").
   */
  onBackToWallet?: () => void;
}) {
  const { address, isConnected, chainId } = useAccount();
  const router = useRouter();
  const publicClient = usePublicClient();
  const { data: walletClient } = useWalletClient();
  const { signTypedDataAsync } = useSignTypedData();
  // Connect / network-switch actions for the pre-connect call-to-action
  // at the bottom of the form (see below).
  const { connect, isPending: isConnecting } = useConnect();
  const { switchChain, isPending: isSwitching } = useSwitchChain();

  const [amount, setAmount] = useState("");
  // The pay currency (default USD₮) and the receive currency. The
  // receive list always excludes the pay coin; a local pay can only
  // reach USD₮ (local→local corridors don't exist on Textile), so
  // switching the pay side to a local resets receive to USD₮.
  const [sellCurrency, setSellCurrency] = useState<FlowCurrency>("USD_T");
  const [currency, setCurrency] = useState<FlowCurrency>("cNGN");
  const [sellPickerOpen, setSellPickerOpen] = useState(false);
  const [receivePickerOpen, setReceivePickerOpen] = useState(false);
  const [stage, setStage] = useState<Stage>("form");
  const [execStep, setExecStep] = useState<ExecStep>("approving");
  const [error, setError] = useState<string | null>(null);
  const [fillPending, setFillPending] = useState(false);
  const [preview, setPreview] = useState<PreviewQuote | null>(null);
  const [firm, setFirm] = useState<RfqResponse | null>(null);
  // Last RFQ minimum Textile reported for a corridor, as atomic sell
  // units — shown under the amount field so the minimum is visible
  // before the next attempt instead of failing again.
  const [knownMinSell, setKnownMinSell] = useState<{
    sell: FlowCurrency;
    buy: FlowCurrency;
    atomic: string;
  } | null>(null);
  // Decimals and balances for every sendable stablecoin, read on-chain
  // (never guessed) once the wallet connects. The picker rows and the
  // balance under the amount input read from these maps.
  const [allDecimals, setAllDecimals] = useState<
    Partial<Record<FlowCurrency, number>>
  >({});
  const [allBalances, setAllBalances] = useState<
    Partial<Record<FlowCurrency, bigint | null>>
  >({});
  const [celoBalance, setCeloBalance] = useState<bigint | null>(null);
  const [txs, setTxs] = useState<TxHashes>({});
  const [filledBuyAmount, setFilledBuyAmount] = useState<string | null>(null);
  const [attributionOk, setAttributionOk] = useState<boolean | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkingFill, setCheckingFill] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewNonce, setPreviewNonce] = useState(0);
  // Whether the on-chain token-details load (decimals + balances) has
  // finished. The live estimate cannot run until the selected coins'
  // decimals are known, and a transient RPC failure used to stall the
  // form forever with no message — so the form now says so and offers
  // a retry instead of stalling silently.
  const [tokenDetailsState, setTokenDetailsState] = useState<
    "idle" | "loading" | "done"
  >("idle");
  const tokenDetailsRunRef = useRef(0);

  const progressRef = useRef<{
    approvalHash: Hex | null;
    swapHash: Hex | null;
    submitted: boolean;
  }>({ approvalHash: null, swapHash: null, submitted: false });
  const reportedRef = useRef(false);
  const previewReqRef = useRef(0);
  const lastPreviewKeyRef = useRef("");
  // MAX auto-adjust: tracks whether the current amount came from tapping
  // MAX, how many times it has already been shrunk to fit the fee, and a
  // fresh copy of the selected send token's balance for the async preview
  // handler.
  const fromMaxRef = useRef(false);
  const maxAdjustCountRef = useRef(0);
  const sellBalanceRef = useRef<bigint | null>(null);
  // Inputs the live firm quote was requested with. The preview effect
  // drops a firm quote when the inputs change — but it must not drop
  // the quote the moment it arrives: the stage change into "confirm"
  // is not an input change. Without this, every issued quote was
  // discarded the instant it arrived, so the confirm panel could never
  // appear and the quote's funds stayed reserved until its deadline.
  const firmInputsRef = useRef<{
    amount: string;
    sell: FlowCurrency;
    buy: FlowCurrency;
  } | null>(null);

  const onCelo = isConnected && chainId === CHAIN.id;
  const ready = onCelo && !!address && !!publicClient && !!walletClient;

  // Selected coins and their on-chain data, derived from the maps.
  // Looked up in COINS (all 8), not SENDABLE_COINS: the stablecoins-
  // only list silently falls back to USD₮/cNGN for any coin it
  // doesn't contain, so a coin outside that list would display wrong
  // even though the state was right (as happened with CELO in Send).
  const sellCoin: CoinDef =
    COINS.find((c) => c.key === sellCurrency) ?? COINS[0];
  const receiveCoin: CoinDef =
    COINS.find((c) => c.key === currency) ?? COINS[1];
  // A local send can only reach USD₮ (local→local corridors don't
  // exist on Textile), so for a local send the receive list is just
  // USD₮ — offering the other locals only leads to a dead-end "no
  // quote" error. A USD₮ send can reach any local coin. The list also
  // always excludes the send coin itself.
  // CELO can be bought when selling USD₮ — the CELO↔USD₮ corridor is
  // live — but it can never be the pay coin (no approval path for
  // native CELO), and no local coin reaches it.
  const celoCoin = COINS.find((c) => c.key === "CELO");
  const receiveCoins = (sellCurrency === "USD_T" && celoCoin
    ? [...SENDABLE_COINS, celoCoin]
    : SENDABLE_COINS
  ).filter(
    (c) =>
      c.key !== sellCurrency &&
      (sellCurrency === "USD_T" || c.key === "USD_T"),
  );
  // CELO can be the receive coin (buy) when selling USD₮. It is not a
  // TOKENS key — it is the native asset, bought through its ERC-20
  // interface address — so the check goes through CoinKey, and the
  // buy token resolves to CELO_TOKEN instead of TOKENS[currency].
  const isCeloReceive = (currency as CoinKey) === "CELO";
  const buyTokenAddress = isCeloReceive ? CELO_TOKEN : TOKENS[currency];
  // 6 is only a display fallback before the on-chain read lands; the
  // preview never quotes until the real decimals are known (see below).
  const sellDecimals = allDecimals[sellCurrency] ?? 6;
  // CELO is 18 decimals and is not in the on-chain decimals map, so it
  // is known outright.
  const buyDecimals = isCeloReceive ? 18 : (allDecimals[currency] ?? 6);
  const sellBalance = allBalances[sellCurrency] ?? null;

  // Hints for the silent stalls: the live estimate shows nothing at all
  // when the amount is below the 1-unit minimum, or the selected coins'
  // decimals never loaded — so the form now says so under the relevant
  // field instead of stalling silently.
  const amountTrimmed = amount.trim();
  const amountNum = Number(amountTrimmed);
  const amountBelowMin =
    /^\d+(\.\d+)?$/.test(amountTrimmed) &&
    !Number.isNaN(amountNum) &&
    amountNum > 0 &&
    amountNum < 1;
  const decimalsMissing =
    ready &&
    (allDecimals[sellCurrency] === undefined ||
      (!isCeloReceive && allDecimals[currency] === undefined));
  const inputsEntered = amountTrimmed !== "";
  const tokenDetailsLoading =
    decimalsMissing && inputsEntered && tokenDetailsState !== "done";
  const tokenDetailsFailed =
    decimalsMissing && inputsEntered && tokenDetailsState === "done";

  // Load the persisted send currency and the last reported RFQ minimum
  // on the client.
  useEffect(() => {
    try {
      const c = window.localStorage.getItem(SEND_CURRENCY_KEY);
      if (
        c &&
        (Object.keys(TOKENS) as FlowCurrency[]).includes(c as FlowCurrency)
      ) {
        setSellCurrency(c as FlowCurrency);
        // The persisted send coin may be a local one while the receive
        // default is cNGN — that pair (cNGN→cNGN, or any local→local)
        // has no corridor, so a local send resets receive to USD₮
        // here too, not only when the send coin is picked by hand.
        if (c !== "USD_T") setCurrency("USD_T");
      }
      const rawMin = window.localStorage.getItem(MIN_SELL_KEY);
      if (rawMin) {
        const parsed = JSON.parse(rawMin) as {
          sell?: string;
          buy?: string;
          atomic?: string;
        };
        if (
          parsed &&
          typeof parsed.atomic === "string" &&
          /^\d+$/.test(parsed.atomic) &&
          (Object.keys(TOKENS) as string[]).includes(parsed.sell ?? "") &&
          ((Object.keys(TOKENS) as string[]).includes(parsed.buy ?? "") ||
            parsed.buy === "CELO")
        ) {
          setKnownMinSell({
            sell: parsed.sell as FlowCurrency,
            buy: parsed.buy as FlowCurrency,
            atomic: parsed.atomic,
          });
        }
      }
    } catch {
      // Storage unavailable — the USD₮ default stands.
    }
  }, []);

  // Load token decimals + balances for every sendable stablecoin, plus
  // the native CELO balance for the gas warning. Decimals are read
  // on-chain, never guessed (IDRX, for example, is 2 decimals, not 6).
  // Gated on address: no chain RPC call happens before the user connects
  // their wallet — the form is disabled until then anyway.
  // Extracted as a callback so the "Couldn't load token details" retry
  // can re-run exactly the same load (decimals AND balances). A run id
  // drops stale responses when the wallet or client changes mid-load.
  const loadTokenDetails = useCallback(async () => {
    if (!publicClient || !address) return;
    const runId = ++tokenDetailsRunRef.current;
    setTokenDetailsState("loading");
    try {
      const keys = SENDABLE_COINS.map((c) => c.key as FlowCurrency);
      const [decList, balList, celoBal] = await Promise.all([
        Promise.all(
          keys.map((k) =>
            tokenDecimals(publicClient, TOKENS[k]).catch(() => null),
          ),
        ),
        Promise.all(
          keys.map((k) =>
            tokenBalance(publicClient, TOKENS[k], address).catch(() => null),
          ),
        ),
        publicClient.getBalance({ address }).catch(() => null),
      ]);
      if (tokenDetailsRunRef.current !== runId) return;
      const d: Partial<Record<FlowCurrency, number>> = {};
      const b: Partial<Record<FlowCurrency, bigint | null>> = {};
      keys.forEach((k, i) => {
        if (decList[i] !== null) d[k] = decList[i] as number;
        b[k] = balList[i];
      });
      setAllDecimals(d);
      setAllBalances(b);
      setCeloBalance(celoBal);
      setTokenDetailsState("done");
    } catch {
      // Balances are a convenience display; the flow re-checks before sending.
      if (tokenDetailsRunRef.current !== runId) return;
      setTokenDetailsState("done");
    }
  }, [publicClient, address]);

  useEffect(() => {
    if (!publicClient || !address) {
      setAllDecimals({});
      setAllBalances({});
      setCeloBalance(null);
      setTokenDetailsState("idle");
      return;
    }
    void loadTokenDetails();
  }, [publicClient, address, loadTokenDetails]);

  // Keep the sell-balance ref fresh for the async preview handler.
  useEffect(() => {
    sellBalanceRef.current = sellBalance;
  }, [sellBalance]);

  // Firm-quote expiry countdown.
  useEffect(() => {
    if (stage !== "confirm" || !firm?.quote) {
      setSecondsLeft(null);
      return;
    }
    const tick = () => {
      const left = Math.max(
        0,
        Math.floor((Date.parse(firm.quote!.expiresAt) - Date.now()) / 1000),
      );
      setSecondsLeft(left);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [stage, firm]);

  // Live estimate: fetch a preview quote automatically as the user types.
  // Only runs when the wallet is connected on Celo and the inputs are
  // valid. Invalid or incomplete input shows no estimate — the field
  // hints below the To / Amount fields, and the token-details line where
  // the estimate would appear, explain why instead of leaving the form
  // silent.
  useEffect(() => {
    // Any new run invalidates a preview fetch scheduled or in flight from a
    // previous run, so fast typing can never show a stale estimate.
    previewReqRef.current += 1;
    if (!ready || stage === "executing" || stage === "done") return;
    // Inputs changed while a firm quote was showing: that quote was for the
    // old inputs, so drop it and fall back to a live preview. The quote's
    // own inputs are recorded when it is requested (firmInputsRef) — the
    // stage change into "confirm" alone is not an input change, so a
    // freshly arrived quote survives.
    if (stage === "confirm") {
      const f = firmInputsRef.current;
      if (
        f === null ||
        f.amount !== amount.trim() ||
        f.sell !== sellCurrency ||
        f.buy !== currency
      ) {
        setFirm(null);
        setStage("preview");
      }
      return;
    }
    const trimmedAmount = amount.trim();
    const n = Number(trimmedAmount);
    const inputsValid =
      /^\d+(\.\d+)?$/.test(trimmedAmount) &&
      !Number.isNaN(n) &&
      n >= 1;
    if (!inputsValid) {
      setPreview(null);
      setPreviewLoading(false);
      if (stage === "preview") setStage("form");
      return;
    }
    // Same coin on both sides has no corridor — never send it to
    // Textile, say so plainly. (The pickers and the persisted-currency
    // load above should prevent this, but this is the backstop.)
    if (sellCurrency === currency) {
      setPreview(null);
      setPreviewLoading(false);
      setError(
        `You can't send ${sellCoin.symbol} to itself — pick a different receive currency.`,
      );
      if (stage === "preview") setStage("form");
      return;
    }
    // Decimals are read on-chain and arrive just after connecting; don't
    // quote until both are known, or an amount would be parsed with the
    // wrong scale (IDRX is 2 decimals, wFIAT tokens are 18). The form
    // shows "Loading token details…" while they load and a retry line if
    // the load finished without them, so this gate no longer stalls
    // silently.
    if (
      allDecimals[sellCurrency] === undefined ||
      (!isCeloReceive && allDecimals[currency] === undefined)
    ) {
      setPreview(null);
      setPreviewLoading(false);
      return;
    }
    const key = `${trimmedAmount}|${sellCurrency}|${currency}|${sellDecimals}|${buyDecimals}`;
    if (key === lastPreviewKeyRef.current && preview) return;
    setPreviewLoading(true);
    const reqId = previewReqRef.current;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const sellAmount = parseUnits(trimmedAmount, sellDecimals);
          const p = await previewQuote({
            chainId: CHAIN.id,
            sellToken: TOKENS[sellCurrency],
            buyToken: buyTokenAddress,
            sellAmount: sellAmount.toString(),
          });
          if (previewReqRef.current !== reqId) return; // stale response
          if (!p) {
            setPreview(null);
            setStage("form");
            setError(
              "No quote available for this corridor right now — makers may be offline. Try again in a bit, or try a smaller amount.",
            );
            return;
          }
          // MAX auto-adjust: the amount came from MAX and settling it
          // (amount + fee) would exceed the send balance, or it sits
          // below the known RFQ minimum, so shrink or raise the amount
          // and let the debounced preview re-run with the adjusted
          // amount. Textile settles amount + fee against the balance, but
          // the preview fee understates the fee Textile requires at the
          // firm quote — the on-chain approval shows takerPays is just
          // the sell amount, yet Textile's balance check needs sell plus
          // a fee several times the preview fee, so a buffer sized to
          // the preview fee still fails. The buffer is therefore 0.25%
          // of the balance (plus a rounding allowance): it scales with
          // trade size and covers that gap. But it is floored at just
          // above the known RFQ minimum — when the balance is barely
          // above the minimum, the buffer alone would push MAX under
          // it and the firm quote would fail a different way. The
          // amount is truncated — never rounded up — so it can never
          // exceed the computed value. At most 2 adjustments per MAX
          // tap — after that the fee-guard warning below takes over
          // instead.
          const maxBalance = sellBalanceRef.current;
          const fee = BigInt(p.feeAmount);
          const knownMin =
            knownMinSell !== null &&
            knownMinSell.sell === sellCurrency &&
            knownMinSell.buy === currency
              ? BigInt(knownMinSell.atomic)
              : null;
          if (
            fromMaxRef.current &&
            maxBalance !== null &&
            maxAdjustCountRef.current < 2 &&
            (BigInt(p.takerPays) + fee > maxBalance ||
              (knownMin !== null && BigInt(p.takerPays) < knownMin))
          ) {
            const buffer = maxBalance / 400n + fee / 50n;
            let adjusted = maxBalance - fee - buffer;
            if (knownMin !== null) {
              const minPlus = knownMin + maxBalance / 100000n;
              if (adjusted < minPlus) adjusted = minPlus;
            }
            const adjustedText = truncateDecimalAmount(
              formatUnits(adjusted, sellDecimals),
            ).replace(/,/g, "");
            if (adjusted > 0n && Number(adjustedText) >= 1) {
              maxAdjustCountRef.current += 1;
              lastPreviewKeyRef.current = key;
              setError(null);
              setPreview(p);
              setStage("preview");
              setAmount(adjustedText);
              return;
            }
          }
          lastPreviewKeyRef.current = key;
          setError(null);
          setPreview(p);
          setStage("preview");
        } catch (err) {
          if (previewReqRef.current !== reqId) return;
          setError(friendlyError(err));
        } finally {
          if (previewReqRef.current === reqId) setPreviewLoading(false);
        }
      })();
    }, 600);
    return () => clearTimeout(timer);
  }, [amount, sellCurrency, currency, ready, sellDecimals, buyDecimals, stage, address, preview, previewNonce, knownMinSell]);

  // Remember a minimum Textile reported for this corridor, for this
  // session and the next (localStorage), so the form can show it before
  // the next attempt instead of failing again.
  function saveKnownMinSell(
    sell: FlowCurrency,
    buy: FlowCurrency,
    atomic: bigint,
  ) {
    const value = { sell, buy, atomic: atomic.toString() };
    setKnownMinSell(value);
    try {
      window.localStorage.setItem(MIN_SELL_KEY, JSON.stringify(value));
    } catch {
      // Storage unavailable — the in-memory value still guides this session.
    }
  }

  // MAX: fill the amount directly with the lowered amount — the
  // balance minus the fee minus the safety buffer — instead of the
  // full balance. The fee is subtracted from the balance up front, so
  // the form never flashes the full balance with a "more than your
  // balance" warning while the preview catches up. The fee is the
  // live preview's fee when there is one, else ~0.02% of the balance
  // (Textile's fee rate); the preview auto-adjust below still
  // fine-tunes it once the fresh quote lands. The stale preview and
  // any error for the old amount are cleared at once so no old
  // warning shows while the new estimate loads.
  function fillMax() {
    if (sellBalance === null || sellBalance === 0n) return;
    fromMaxRef.current = true;
    maxAdjustCountRef.current = 0;
    const feeEstimate =
      preview !== null ? BigInt(preview.feeAmount) : sellBalance / 5000n;
    const buffer = sellBalance / 400n + feeEstimate / 50n;
    let value = sellBalance - feeEstimate - buffer;
    if (value < 0n) value = 0n;
    const knownMin =
      knownMinSell !== null &&
      knownMinSell.sell === sellCurrency &&
      knownMinSell.buy === currency
        ? BigInt(knownMinSell.atomic)
        : null;
    if (knownMin !== null) {
      const minPlus = knownMin + sellBalance / 100000n;
      if (value < minPlus) value = minPlus;
    }
    const text = truncateDecimalAmount(
      formatUnits(value, sellDecimals),
    ).replace(/,/g, "");
    setPreview(null);
    setError(null);
    setAmount(text);
  }

  function selectSellCurrency(c: FlowCurrency) {
    setSellCurrency(c);
    try {
      window.localStorage.setItem(SEND_CURRENCY_KEY, c);
    } catch {
      // Ignore storage failures.
    }
    // The receive coin must differ from the send coin. A local send can
    // only reach USD₮ (local→local corridors don't exist on Textile),
    // so it defaults the receive side to USD₮; a USD₮ send defaults
    // back to cNGN.
    if (currency === c) setCurrency(c === "USD_T" ? "cNGN" : "USD_T");
    setSellPickerOpen(false);
  }

  function selectReceiveCurrency(c: FlowCurrency) {
    setCurrency(c);
    setReceivePickerOpen(false);
  }

  // Flip the pair (cNGN→USD₮ becomes USD₮→cNGN). A flip is always
  // valid: every quotable pair is USD₮↔local in one direction or the
  // other, so no dead-end pair can result. The amount stays as typed;
  // the estimate re-runs for the new direction and the fee/minimum
  // lines follow it. The old preview and firm quote were for the old
  // direction, so they are dropped at once.
  function swapCurrencies() {
    const prevSell = sellCurrency;
    setSellCurrency(currency);
    setCurrency(prevSell);
    try {
      window.localStorage.setItem(SEND_CURRENCY_KEY, currency);
    } catch {
      // Ignore storage failures.
    }
    setPreview(null);
    setFirm(null);
    setError(null);
    if (stage === "preview" || stage === "confirm") setStage("form");
  }

  async function getFirmQuote() {
    if (!address) return;
    setError(null);
    setBusy(true);
    try {
      const sellAmount = parseUnits(amount, sellDecimals);
      const base = {
        chainId: CHAIN.id,
        sellToken: TOKENS[sellCurrency],
        buyToken: buyTokenAddress,
        sellAmount: sellAmount.toString(),
        taker: address,
      };
      let { rfq, needsProof } = await requestFirmQuote(base);
      if (needsProof) {
        // Textile wants proof you control the taker wallet — sign the
        // TakerControl message in your wallet, then retry with the proof.
        const nonce = newTakerControlNonce();
        const issuedAt = Date.now();
        const signature = await signTypedDataAsync({
          domain: TAKER_CONTROL_DOMAIN,
          types: TAKER_CONTROL_TYPES,
          primaryType: "TakerControl",
          message: {
            taker: address,
            chainId: BigInt(CHAIN.id),
            nonce,
            issuedAt: BigInt(issuedAt),
          },
        });
        ({ rfq, needsProof } = await requestFirmQuote({
          ...base,
          takerProof: { nonce, issuedAt, signature },
        }));
        if (needsProof) {
          throw new Error("Textile still needs a proof of wallet control — please try again.");
        }
      }
      if (rfq.status === "no_quote" || !rfq.quote || !rfq.transactions) {
        throw new Error(
          `No firm quote right now${rfq.reason ? `: ${rfq.reason}` : ""}. Try a smaller amount or try again shortly.`,
        );
      }
      // Fee guard: never proceed on a quote the wallet can't cover.
      // The firm quote's takerPays is the total debit (amount + fee) —
      // it is also the amount the approval step pulls — so the guard
      // checks takerPays alone. Adding the fee on top of it would
      // double-count the fee and block quotes the wallet can cover.
      // (The preview's takerPays is just the sell amount, so the
      // preview guard and the MAX auto-adjust do add the fee there.)
      const totalDebit = BigInt(rfq.quote.takerPays);
      if (sellBalance !== null && totalDebit > sellBalance) {
        throw new Error(
          `That amount plus the fee is more than your balance — the quote needs ${formatUnits(totalDebit, sellDecimals)} ${sellCurrency} but your wallet holds ${formatUnits(sellBalance, sellDecimals)} ${sellCurrency}. Lower the amount slightly.`,
        );
      }
      firmInputsRef.current = {
        amount: amount.trim(),
        sell: sellCurrency,
        buy: currency,
      };
      setFirm(rfq);
      setStage("confirm");
    } catch (err) {
      // Textile reports its RFQ minimum in the error itself — remember
      // it for this corridor so the form can show it before the next
      // attempt instead of failing again.
      const rawMessage = err instanceof Error ? err.message : String(err);
      const minMatch = rawMessage.match(
        /below the RFQ minimum \((\d+) atomic units\)/,
      );
      if (minMatch) {
        try {
          saveKnownMinSell(sellCurrency, currency, BigInt(minMatch[1]));
        } catch {
          // Unparseable minimum — the error message still says it.
        }
      }
      // When Textile reports required/available (e.g. insufficient_funds),
      // show the numbers in the error: they say whether Textile sees too
      // little in the wallet or is asking for more than the amount + fee.
      const e = err as Error & {
        details?: { required?: string; available?: string };
      };
      let message = friendlyError(err);
      if (
        e.details?.required !== undefined &&
        e.details?.available !== undefined
      ) {
        try {
          const need = formatUnits(BigInt(e.details.required), sellDecimals);
          const seen = formatUnits(BigInt(e.details.available), sellDecimals);
          message += ` Textile needs ${need} ${sellCurrency} but sees ${seen} ${sellCurrency} in your wallet.`;
        } catch {
          // Non-numeric details — keep the original message.
        }
      }
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Finish a swap once Textile confirms the fill: the bought coins are
   * already in your wallet — there is no payout step. Verifies the
   * attribution tag on the swap transaction, then shows the done panel.
   */
  async function finishSwap() {
    if (!publicClient || !firm) return;
    const codes = await verifyAttribution(publicClient, progressRef.current.swapHash!);
    setAttributionOk(!!codes && codes.includes(ATTRIBUTION_TAG));
    setExecStep("done");
    setStage("done");
    if (!reportedRef.current && firm.quote) {
      reportedRef.current = true;
      onSwapDone?.();
    }
  }

  async function checkFillAgain() {
    if (!firm) return;
    setError(null);
    setFillPending(false);
    setCheckingFill(true);
    try {
      const status = await getRfqStatus({
        rfqId: firm.rfqId,
        claimToken: firm.claimToken,
      });
      if (status.status === "filled") {
        setFilledBuyAmount(status.buyAmount);
        await finishSwap();
      } else {
        setFillPending(true);
        setError(
          `Swap still not confirmed filled (status: ${status.status}). You can check again — your swapped ${currency} is safe in your wallet.`,
        );
      }
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setCheckingFill(false);
    }
  }

  async function execute() {
    if (!firm?.quote || !firm.transactions || !address || !walletClient || !publicClient) return;
    setError(null);
    setFillPending(false);
    setBusy(true);
    setStage("executing");
    const tagged = getTaggedWalletClient(walletClient);
    const sellAmount = BigInt(firm.quote.takerPays);
    try {
      // 1. Approval — must confirm before the swap is broadcast.
      if (!progressRef.current.approvalHash) {
        setExecStep("approving");
        const { resetHash, hash } = await approveIfNeeded(
          publicClient,
          tagged,
          TOKENS[sellCurrency],
          address,
          sellAmount,
          address,
        );
        if (resetHash) setTxs((t) => ({ ...t, approvalReset: resetHash }));
        if (hash) {
          progressRef.current.approvalHash = hash;
          setTxs((t) => ({ ...t, approval: hash }));
        }
      }
      // 2. Swap — broadcast exactly what Textile returned.
      if (!progressRef.current.swapHash) {
        setExecStep("swapping");
        const swapHash = await executeSwap(tagged, firm.quote, firm.transactions.swap, address);
        progressRef.current.swapHash = swapHash;
        setTxs((t) => ({ ...t, swap: swapHash }));
        await publicClient.waitForTransactionReceipt({ hash: swapHash });
      }
      // 3. Report the hash, then wait for Textile to confirm the fill.
      setExecStep("confirming");
      if (!progressRef.current.submitted) {
        try {
          await submitTx({
            rfqId: firm.rfqId,
            claimToken: firm.claimToken,
            txHash: progressRef.current.swapHash!,
          });
          progressRef.current.submitted = true;
        } catch {
          // Best effort — the fill poll below still works.
        }
      }
      let status = await getRfqStatus({
        rfqId: firm.rfqId,
        claimToken: firm.claimToken,
      });
      let tries = 0;
      while (status.status !== "filled" && tries < 30) {
        await new Promise((r) => setTimeout(r, 3000));
        status = await getRfqStatus({
          rfqId: firm.rfqId,
          claimToken: firm.claimToken,
        });
        tries++;
      }
      if (status.status !== "filled") {
        setFillPending(true);
        throw new Error(
          `Swap was sent but the fill is not confirmed yet (status: ${status.status}). Your swapped ${currency} is in your wallet — check again below instead of starting over.`,
        );
      }
      setFilledBuyAmount(status.buyAmount);
      // 4. Done — the bought coins are already in your wallet; there
      // is no payout step on a self-swap.
      await finishSwap();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  function retry() {
    setError(null);
    if (fillPending) {
      void checkFillAgain();
      return;
    }
    if (stage === "form" || stage === "preview") {
      // Preview fetch failed: fetch it again live; firm quote failed: ask again.
      if (preview) void getFirmQuote();
      else setPreviewNonce((n) => n + 1);
      return;
    }
    if (stage === "confirm") void getFirmQuote();
    else if (stage === "executing") void execute();
  }

  function resetAll() {
    setStage("form");
    setExecStep("approving");
    setError(null);
    setFillPending(false);
    setPreview(null);
    setFirm(null);
    setTxs({});
    setFilledBuyAmount(null);
    setAttributionOk(null);
    fromMaxRef.current = false;
    maxAdjustCountRef.current = 0;
    reportedRef.current = false;
    firmInputsRef.current = null;
    progressRef.current = {
      approvalHash: null,
      swapHash: null,
      submitted: false,
    };
  }

  const quoteExpired = stage === "confirm" && secondsLeft !== null && secondsLeft <= 0;

  // Fee guard for the live estimate: settling costs amount + fee, so if
  // the preview's takerPays plus its fee exceeds the send balance, the
  // user is warned and cannot proceed to a firm quote on that amount.
  const takerPaysExceedsBalance =
    stage === "preview" &&
    preview !== null &&
    sellBalance !== null &&
    BigInt(preview.takerPays) + BigInt(preview.feeAmount) > sellBalance;

  // Minimum send for this corridor. The exact value comes from Textile
  // itself when a firm quote has reported it (remembered per corridor);
  // before that, the live preview rate estimates it as the sell amount
  // that buys 1 unit of the receive currency — which is about $1 when
  // receiving USD₮, so the estimate is only shown for USD₮ receives
  // (for other pairs 1 buy unit is not $1, and the estimate would be
  // meaningless). The estimate runs a touch high — Textile's own
  // minimum sits slightly below it — so it is display-only: it never
  // blocks a quote, only the exact reported minimum warns.
  const knownMinForPair =
    knownMinSell !== null &&
    knownMinSell.sell === sellCurrency &&
    knownMinSell.buy === currency
      ? BigInt(knownMinSell.atomic)
      : null;
  const estimatedMinSell =
    knownMinForPair === null &&
    currency === "USD_T" &&
    preview !== null &&
    preview.rateRay
      ? (() => {
          try {
            return (
              (10n ** BigInt(buyDecimals) * 10n ** 27n) /
              BigInt(preview.rateRay)
            );
          } catch {
            return null;
          }
        })()
      : null;
  const amountBelowKnownMin =
    knownMinForPair !== null &&
    /^\d+(\.\d+)?$/.test(amountTrimmed) &&
    !Number.isNaN(amountNum) &&
    (() => {
      try {
        return parseUnits(amountTrimmed, sellDecimals) < knownMinForPair;
      } catch {
        return false;
      }
    })();
  const steps: ExecStep[] = ["approving", "swapping", "confirming", "done"];
  const execIndex = steps.indexOf(execStep);
  const stepLabels = buildStepLabels(sellCoin.symbol, receiveCoin.symbol);

  // Rate is always quoted against 1 USD₮ (e.g. 1 USD₮ ≈ 1,444.02 cNGN)
  // — the direction people think in, whichever side USD₮ is on. Every
  // corridor here is USD₮ ↔ a local stablecoin, so the "local" side is
  // whichever one is not USD₮.
  const localPerUsdt =
    preview || firm?.quote
      ? (() => {
          const q = preview ?? firm!.quote!;
          const sell = Number(
            formatUnits(BigInt(q.sellAmount), sellDecimals),
          );
          const buy = Number(
            formatUnits(BigInt(q.buyAmount), buyDecimals),
          );
          if (!sell || !buy) return null;
          return sellCurrency === "USD_T" ? buy / sell : sell / buy;
        })()
      : null;
  const localSymbol =
    sellCurrency === "USD_T" ? receiveCoin.symbol : sellCoin.symbol;

  return (
    <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      {isConnected && !onCelo && (
        <div className="mt-5 rounded-xl bg-amber-50 p-4 text-sm text-amber-800">
          Your wallet is on the wrong network. Switch to Celo mainnet to
          continue.
        </div>
      )}

      {error && (
        <div className="mt-5 rounded-xl bg-red-50 p-4 text-sm text-red-800">
          <p className="font-semibold">Something went wrong</p>
          <p className="mt-1">{error}</p>
          <button
            type="button"
            onClick={retry}
            disabled={busy || checkingFill}
            className="mt-3 rounded-full bg-red-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-800 disabled:opacity-50"
          >
            {checkingFill ? "Checking…" : busy ? "Working…" : "Try again"}
          </button>
        </div>
      )}

      {(stage === "form" || stage === "preview" || stage === "confirm") && (
        <div className="mt-6 space-y-4">
          {/* You pay — a card, not a plain field: the swap screen is a
              pair of cards with a flip button between them, like a DEX. */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-slate-800">You pay</span>
              {sellBalance !== null && allDecimals[sellCurrency] !== undefined && (
                <span className="text-xs text-slate-500">
                  Balance: {formatTokenAmount(sellBalance, sellDecimals)}{" "}
                  {sellCoin.symbol}
                </span>
              )}
            </div>
            <div className="mt-2 flex items-center gap-2">
              <input
                id="amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => {
                  // Any manual edit means the amount no longer came from
                  // MAX, so the fee is no longer deducted automatically.
                  fromMaxRef.current = false;
                  setAmount(e.target.value);
                }}
                placeholder="0.00"
                disabled={!ready || busy}
                className="min-w-0 flex-1 bg-transparent text-2xl font-bold text-slate-800 placeholder:text-slate-300 focus:outline-none disabled:opacity-60"
              />
              {/* Pay currency — same MiniPay picker as the balance
                  card: logo + symbol, opens the bottom sheet. */}
              <button
                type="button"
                onClick={() => setSellPickerOpen(true)}
                disabled={!ready || busy}
                aria-haspopup="dialog"
                aria-expanded={sellPickerOpen}
                aria-label={`Pay currency: ${sellCoin.symbol}. Tap to change.`}
                className="flex shrink-0 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-slate-800 transition hover:bg-slate-50 disabled:opacity-40"
              >
                <CoinIcon coin={sellCoin} size={24} />
                {sellCoin.symbol}
                <svg
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-slate-400"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
              <button
                type="button"
                onClick={fillMax}
                disabled={
                  !ready || busy || sellBalance === null || sellBalance === 0n
                }
                className="shrink-0 rounded-xl border border-green-600 px-4 py-2.5 text-sm font-bold text-green-700 transition hover:bg-green-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                MAX
              </button>
            </div>
            {knownMinForPair !== null && (
              <p className="mt-2 text-xs text-slate-500">
                Minimum swap:{" "}
                {formatTokenAmount(knownMinForPair, sellDecimals)}{" "}
                {sellCoin.symbol}
                {currency === "USD_T" ? " (≈ $1)" : ""}
              </p>
            )}
            {knownMinForPair === null && estimatedMinSell !== null && (
              <p className="mt-2 text-xs text-slate-500">
                Minimum swap ≈{" "}
                {formatTokenAmount(estimatedMinSell, sellDecimals)}{" "}
                {sellCoin.symbol} (≈ $1)
              </p>
            )}
            {amountBelowKnownMin && knownMinForPair !== null && (
              <p className="mt-2 text-xs text-red-700">
                Below the minimum — swap at least{" "}
                {formatTokenAmount(knownMinForPair, sellDecimals)}{" "}
                {sellCoin.symbol}.
              </p>
            )}
            {amountBelowMin && (
              <p className="mt-2 text-xs text-amber-700">
                Minimum amount is 1.
              </p>
            )}
          </div>

          {/* Flip the pair — this screen's own control, between the
              two cards. A flip is always valid: every quotable pair
              is USD₮↔local in one direction or the other. */}
          <div className="relative z-10 -my-2 flex justify-center">
            <button
              type="button"
              onClick={swapCurrencies}
              disabled={!ready || busy || isCeloReceive}
              aria-label={`Swap currencies: pay ${receiveCoin.symbol} and receive ${sellCoin.symbol}`}
              title={isCeloReceive ? "CELO can't be sold through a quote" : "Swap currencies"}
              className="rounded-full border border-slate-300 bg-white p-2.5 text-green-700 shadow-sm transition hover:bg-green-50 disabled:opacity-40"
            >
              <svg
                aria-hidden="true"
                className="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M7 4v13" />
                <path d="m4 14 3 3 3-3" />
                <path d="M17 20V7" />
                <path d="m14 10 3-3 3 3" />
              </svg>
            </button>
          </div>

          {/* You receive — the live estimate shows here, in the card,
              instead of a separate estimate box below the form. */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-slate-800">You receive</span>
              {preview !== null && (
                <span className="text-xs text-slate-500">
                  ≈ {formatTokenAmount(BigInt(preview.buyAmount), buyDecimals)}{" "}
                  {receiveCoin.symbol}
                </span>
              )}
            </div>
            <div className="mt-2 flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-2xl font-bold text-slate-800">
                {preview !== null
                  ? formatTokenAmount(BigInt(preview.buyAmount), buyDecimals)
                  : "0.00"}
              </span>
              <button
                type="button"
                onClick={() => setReceivePickerOpen(true)}
                disabled={!ready || busy}
                aria-haspopup="dialog"
                aria-expanded={receivePickerOpen}
                aria-label={`Receive currency: ${receiveCoin.symbol}. Tap to change.`}
                className="flex shrink-0 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-slate-800 transition hover:bg-slate-50 disabled:bg-slate-50 disabled:opacity-60"
              >
                <CoinIcon coin={receiveCoin} size={24} />
                {receiveCoin.symbol}
                <svg
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-slate-400"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            </div>
            {preview !== null && (
              <dl className="mt-2 space-y-1 text-xs text-slate-500">
                <div className="flex justify-between gap-4">
                  <dt>Fee</dt>
                  <dd className="font-semibold text-slate-700">
                    {formatTokenAmount(BigInt(preview.feeAmount), sellDecimals)}{" "}
                    {sellCoin.symbol}
                  </dd>
                </div>
                {localPerUsdt !== null && (
                  <div className="flex justify-between gap-4">
                    <dt>Rate</dt>
                    <dd className="font-semibold text-slate-700">
                      1 USD₮ ≈ {localPerUsdt.toLocaleString(undefined, { maximumFractionDigits: 4 })} {localSymbol}
                    </dd>
                  </div>
                )}
              </dl>
            )}
            {sellCurrency !== "USD_T" && (
              <p className="mt-2 text-xs text-slate-500">
                Swapping {sellCoin.symbol} can only reach USD₮ — swapping
                between local currencies isn&apos;t supported.
              </p>
            )}
            {celoBalance !== null && celoBalance === 0n && (
              <p className="mt-2 text-xs text-amber-700">
                Your CELO balance is 0 — you need a little CELO for gas.
              </p>
            )}
          </div>

          {previewLoading && (
            <p className="text-xs text-slate-500">Getting estimate…</p>
          )}

          {/* Token details are the estimate's missing piece: if the
              selected coins' decimals never loaded, the preview cannot
              run. Say so where the estimate would appear — a loading
              line while the load is in flight, and a retry line (which
              re-fetches decimals AND balances) once it has failed. */}
          {tokenDetailsLoading && (
            <p className="text-xs text-slate-500">Loading token details…</p>
          )}
          {tokenDetailsFailed && (
            <div className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800">
              <p className="font-medium">
                Couldn't load token details — the estimate can't run without
                them.
              </p>
              <button
                type="button"
                onClick={() => void loadTokenDetails()}
                className="mt-2 rounded-full bg-amber-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-amber-800"
              >
                Try again
              </button>
            </div>
          )}

          {/* Send and receive currency pickers — the same shared
              MiniPay sheet as the balance card. */}
          <CoinPicker
            open={sellPickerOpen}
            onClose={() => setSellPickerOpen(false)}
            coins={SENDABLE_COINS}
            selectedKey={sellCurrency}
            onSelect={(c) => selectSellCurrency(c as FlowCurrency)}
            balances={allBalances}
            decimals={allDecimals}
            title="Pay currency"
          />
          <CoinPicker
            open={receivePickerOpen}
            onClose={() => setReceivePickerOpen(false)}
            coins={receiveCoins}
            selectedKey={currency}
            onSelect={(c) => selectReceiveCurrency(c as FlowCurrency)}
            balances={{ ...allBalances, CELO: celoBalance }}
            decimals={{ ...allDecimals, CELO: 18 }}
            title="Receive currency"
          />

          {/* A visible primary action at every stage: before a wallet is
              connected the form used to end after the receive card with
              nothing to tap, so the page looked dead. This starts the
              connect flow; on the wrong network it offers the switch
              instead. Once connected on Celo the quote flow below takes
              over and this button disappears. */}
          {(!isConnected || !onCelo) && (
            <div className="pt-2">
              {!isConnected ? (
                <button
                  type="button"
                  onClick={() => connect({ connector: injected() })}
                  disabled={isConnecting}
                  className="w-full rounded-full bg-green-600 px-5 py-3 text-sm font-semibold text-white transition hover:bg-green-700 disabled:opacity-50"
                >
                  {isConnecting ? "Connecting…" : "Connect wallet to swap"}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => switchChain({ chainId: CHAIN.id })}
                  disabled={isSwitching}
                  className="w-full rounded-full bg-amber-600 px-5 py-3 text-sm font-semibold text-white transition hover:bg-amber-700 disabled:opacity-50"
                >
                  {isSwitching ? "Switching…" : "Switch to Celo mainnet"}
                </button>
              )}
            </div>
          )}

          {/* Get firm quote — under the cards, once a live estimate
              exists. The receive card above already shows the estimate;
              this locks the exact amounts. */}
          {stage === "preview" && preview && (
            <div>
              {takerPaysExceedsBalance && (
                <p className="rounded-xl bg-amber-50 p-3 text-xs font-medium text-amber-800">
                  That amount plus the fee is more than your balance — lower
                  the amount slightly.
                </p>
              )}
              <button
                type="button"
                onClick={() => void getFirmQuote()}
                disabled={busy || takerPaysExceedsBalance}
                className="w-full rounded-full bg-green-600 px-5 py-3 text-sm font-semibold text-white transition hover:bg-green-700 disabled:opacity-50"
              >
                {busy ? "Requesting firm quote… (up to ~70s)" : "Get firm quote"}
              </button>
              <p className="mt-2 text-center text-xs text-slate-500">
                This is an estimate. The firm quote locks the exact amounts.
              </p>
            </div>
          )}
        </div>
      )}

      {stage === "confirm" && firm?.quote && firm.transactions && (
        <div className="mt-6 rounded-xl border border-green-600 bg-green-50 p-5">
          <p className="text-sm font-semibold text-slate-800">
            Firm quote — check everything before you confirm
          </p>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-slate-500">You pay</dt>
              <dd className="min-w-0 font-semibold text-slate-800">
                {formatTokenAmount(BigInt(firm.quote.takerPays), sellDecimals)}{" "}
                {sellCoin.symbol}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-slate-500">You receive</dt>
              <dd className="min-w-0 font-semibold text-slate-800">
                {formatTokenAmount(BigInt(firm.quote.buyAmount), buyDecimals)} {currency}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-slate-500">Fee</dt>
              <dd className="min-w-0 font-semibold text-slate-800">
                {formatTokenAmount(BigInt(firm.quote.feeAmount), sellDecimals)}{" "}
                {sellCoin.symbol}
              </dd>
            </div>
            {localPerUsdt !== null && (
              <div className="flex justify-between gap-4">
                <dt className="shrink-0 text-slate-500">Rate</dt>
                <dd className="min-w-0 font-semibold text-slate-800">
                  1 USD₮ ≈ {localPerUsdt.toLocaleString(undefined, { maximumFractionDigits: 4 })} {localSymbol}
                </dd>
              </div>
            )}
          </dl>
          <p className="mt-3 text-xs text-slate-500">
            {quoteExpired
              ? "This quote has expired — request a new one."
              : secondsLeft !== null
                ? `Quote expires in ${secondsLeft}s. The approval and swap will each ask you to confirm in your wallet.`
                : "The approval and swap will each ask you to confirm in your wallet."}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void execute()}
              disabled={busy || quoteExpired}
              className="rounded-full bg-green-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-green-700 disabled:opacity-50"
            >
              {busy ? "Working…" : "Swap"}
            </button>
            <button
              type="button"
              onClick={() => {
                setStage("preview");
                setFirm(null);
                setError(null);
              }}
              disabled={busy}
              className="rounded-full border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {stage === "executing" && (
        <div className="mt-6">
          <ol className="space-y-3">
            {steps.map((step, i) => {
              const done = i < execIndex || step === "done" && execStep === "done";
              const active = step === execStep && execStep !== "done";
              const stepHash =
                step === "approving"
                  ? txs.approval
                  : step === "swapping"
                    ? txs.swap
                    : undefined;
              return (
                <li key={step} className="flex items-start gap-3">
                  <span
                    className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                      done
                        ? "bg-green-600 text-white"
                        : active
                          ? "bg-green-100 text-green-700"
                          : "bg-slate-100 text-slate-400"
                    }`}
                  >
                    {done ? "✓" : i + 1}
                  </span>
                  <div className="min-w-0">
                    <p
                      className={`text-sm font-semibold ${
                        done || active ? "text-slate-800" : "text-slate-400"
                      }`}
                    >
                      {stepLabels[step]}
                      {active && busy ? "…" : ""}
                    </p>
                    {stepHash && <TxLink hash={stepHash} label="Transaction" />}
                    {step === "approving" && txs.approvalReset && (
                      <p>
                        <TxLink hash={txs.approvalReset} label="Allowance reset" />
                      </p>
                    )}
                    {step === "confirming" && fillPending && (
                      <button
                        type="button"
                        onClick={() => void checkFillAgain()}
                        disabled={checkingFill}
                        className="mt-2 rounded-full bg-green-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-green-700 disabled:opacity-50"
                      >
                        {checkingFill ? "Checking…" : "Check fill status again"}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          <p className="mt-4 text-xs text-slate-500">
            Every transaction carries the PayBridge attribution tag{" "}
            <code className="font-mono">{ATTRIBUTION_TAG}</code>.
          </p>
        </div>
      )}

      {stage === "done" && firm?.quote && (
        <div className="mt-6 rounded-xl border border-green-600 bg-green-50 p-5">
          <p className="text-lg font-bold text-slate-800">Swapped ✓</p>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-slate-500">You paid</dt>
              <dd className="min-w-0 font-semibold text-slate-800">
                {formatTokenAmount(BigInt(firm.quote.takerPays), sellDecimals)}{" "}
                {sellCoin.symbol}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-slate-500">You received</dt>
              <dd className="min-w-0 font-semibold text-slate-800">
                {filledBuyAmount
                  ? formatTokenAmount(BigInt(filledBuyAmount), buyDecimals)
                  : formatTokenAmount(BigInt(firm.quote.buyAmount), buyDecimals)}{" "}
                {currency}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-slate-500">Fee</dt>
              <dd className="min-w-0 font-semibold text-slate-800">
                {formatTokenAmount(BigInt(firm.quote.feeAmount), sellDecimals)}{" "}
                {sellCoin.symbol}
              </dd>
            </div>
          </dl>
          <div className="mt-4 space-y-1.5">
            {txs.approval && <TxLink hash={txs.approval} label="Approval" />}
            {txs.swap && <TxLink hash={txs.swap} label="Swap" />}
          </div>
          {attributionOk === true && (
            <p className="mt-3 text-xs font-semibold text-green-700">
              ✓ Attribution tag verified on-chain.
            </p>
          )}
          {attributionOk === false && (
            <p className="mt-3 text-xs text-amber-700">
              The tag was included in every transaction — it could not be
              verified on this swap automatically. Check the swap transaction
              on Celoscan.
            </p>
          )}
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={resetAll}
              className="rounded-full bg-green-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-green-700"
            >
              Swap again
            </button>
            <button
              type="button"
              onClick={() => {
                if (onBackToWallet) onBackToWallet();
                else router.push("/");
              }}
              className="rounded-full border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              Back to wallet
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
