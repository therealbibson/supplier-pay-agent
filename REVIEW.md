# PayBridge — code review guide

PayBridge is a Celo hackathon entry (Stablecoin Corridors track): an agent
and a MiniPay-style web app that get a Textile FX quote and pay an overseas
supplier in their local stablecoin on Celo mainnet (chain 42220). It is
already submitted; review for correctness and safety, not for new features.

## Non-negotiables — flag any violation as blocking

- **Every transaction must carry the attribution tag.** All transactions go
  through a tagged wallet client (`withAttribution`): `getTaggedWalletClient`
  in `src/attribution.ts` for the agent CLI and in `web/lib/execute.ts` for
  the web app. Never add a new wallet client, `sendTransaction`,
  or `writeContract` call site that bypasses it — a forgotten call site
  produces untagged transactions with no error anywhere.
- **The tag is `celo_7f040b6e9d4f`, used verbatim.** Never re-derive it from
  the repo slug or project name; it does not match that derivation.
- **No secrets in code.** No private key, seed, password, or API key in
  source, tests, or comments. Keys live in `.env` only (gitignored).
- **Non-custodial.** Connecting a wallet shares only the public address
  and requests no signature. The app must not touch a wallet until the
  user clicks Connect, and approvals are for the exact amount only.
- **Exact money, never rounded up.** Amounts are truncated, not rounded.
  `takerPays` already includes the Textile fee — do not add the fee again.
  MAX must re-read the balance fresh and leave gas behind (0.03 CELO
  reserve for CELO sends).

## Money flows to check carefully

- Textile RFQ: preview (free, no signature) → firm quote → approve →
  swap → submit tx hash. A firm quote reserves the sell amount until its
  deadline with no early release, so never issue a firm quote the flow
  will not execute, and never retry while one is live.
- RFQ minimum is ~$1 (e.g. ~1,445 cNGN for cNGN → USD₮); show the exact
  minimum once Textile reports it, per corridor.
- Same-coin Send is a direct ERC-20 transfer (no quote, no swap fee).
  CELO can only be sent directly, CELO → CELO — Textile has no CELO
  corridor, so there is no CELO swap and the flip button must stay
  disabled while CELO is the receive coin.
- Rates are always quoted as 1 USD₮ ≈ the local amount.
- Failures must say plainly why (forward Textile's real error); never
  fail silently, and never claim "makers may be offline" for a missing
  corridor — say there is no route for that pair.

## Web app (`web/`)

- Fixed screens, no page scroll (`h-dvh` flex columns); lists scroll
  inside their own screen; bottom tabs on every screen including
  Send/Swap. Do not reintroduce page scroll or a footer.
- No reassurance text under the Connect button.
- Coin labels come from the all-coins list, not the stablecoins-only
  list (a CELO pick must never display as USD₮/cNGN).
- Balance card: whole-wallet value in USD₮, Balances list sorted by
  USD₮ value (highest first, zeros last); tap the total to hide/show.

## Tests and checks

- `npm test` (agent, `test/agent.test.ts`) must pass — tests use no
  secrets, no network, and no transactions. `npm run typecheck` must pass.
- A change to money, quote, approval, or payout logic without a test
  covering the new branch is a blocking gap, not a nit.

## Out of scope for review suggestions

- Do not propose bank-account payouts, new corridors, or new features:
  bank sending is a post-deadline v2 through a licensed off-ramp, and
  submissions close Mon 7 Dec 2026, 10:00 WAT.
