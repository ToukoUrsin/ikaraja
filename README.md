# Ikäraja

**Age-checked shopping between AI agents on Concordium.** A shopping agent buys drinks for a verified human from a store agent. Both agents prove who they are with Concordium Agent Registry badges and talk over A2A. The human signs consent to the exact order, the store asks a zero-knowledge age proof scaled to each item (18+ or 20+, per Finnish law), and the agent pays over x402 with sponsored fees. The store anchors the proof request, the audit record and any refusal on chain.

Live demo: **https://hk-concordium-trusted-age.fly.dev**. Pick a demo persona and press *Send the agent*, or pick **You** to sign and prove with your own Concordium Wallet (Chrome extension, testnet).

## The number

**9 of 9** live scenarios handled correctly on Concordium testnet. The **naive baseline gets 2 of 9**, executed on the same inputs, not assumed: the same app with `mode=naive`. Its shopper trusts any store card that carries a badge extension. Its store checks only that the buyer card has one, asks one flat 18+ proof not bound to the order, checks no consent signature and accepts any payer.

| Scenario | Ikäraja | Naive baseline |
|---|---|---|
| S1 Mikko (31) asks for ciders and a gin | sold, 20+ proven | sold |
| S2 Aino (19) asks for ciders and a gin | ciders sold with an 18+ proof, gin left out | **gin sold to a 19-year-old** |
| S3 Aino forces a whisky order (needs 20+) | proof rejected, refusal recorded | **sold** |
| S4 Leo (17) asks for ciders and a gin | nothing sold | nothing sold |
| S5 copy of the store card on another URL | refused before any data or money | **trusted** |
| S6 consent signed by someone else | refused | **sold** |
| S7 a valid proof made for another order, replayed | refused, refusal recorded | **sold** |
| S8 someone else pays | refused, refusal recorded | **sold** |
| S9 buyer agent shows another agent's card | refused | **sold** |

Each row links its run id and transaction hashes in [`numbers.json`](numbers.json) (measured on the deployed app, commit in the file). Every attack is also a menu item in the app, so anyone can rerun it in either mode.

Why per-item age matters: **2,059 of 11,650** products in Alko's public product list (17.7%) are over 22% ABV, and Finnish law (Alcohol Act s.37) forbids selling them to anyone under 20. A flat "18+" gate sells all of them to 18- and 19-year-olds. The best per-category rule still gets 240 products wrong (196 too permissive), because liqueurs, flavoured spirits and bitters straddle the 22% line. Ikäraja decides per product from its ABV.

Other measured facts: the buyer pays **0 CCD** in fees (S1: balance drop equals the price exactly; the store's sponsor pays). The store learns **0** personal attributes, only "born before date X". A purchase is **3 transactions** (proof request, payment, audit record), **1,878 energy**, which at today's mainnet chain parameters is **€0.038 per sale** ([`evidence/cost.json`](evidence/cost.json), `scripts/cost.mjs`). Agent time from request to receipt was 24 to 30 s in the measured runs, nearly all of it waiting for testnet finality.

**With a real wallet:** [`evidence/wallet-run.json`](evidence/wallet-run.json) is a purchase on the deployed app made with the Concordium Browser Wallet 2.12.2: consent signed in the wallet, 20+ proof made in the wallet, paid by the open agent. Proof request [4d5366d7…](https://ccdexplorer.io/testnet/transaction/4d5366d7c1490291249af70e180749ac7b02964ca020eaf90420773d879d12e7), payment [d8aecb4d…](https://ccdexplorer.io/testnet/transaction/d8aecb4d248d3fa88330a9f131420b09e2b8b1e7af218854788967d990cedd78), audit record [429436c7…](https://ccdexplorer.io/testnet/transaction/429436c717e2ce7a1fe8d18b226000989efa678c50da21395e9add6853210ec3).

Reproduce: `npm ci && node scripts/eval.mjs` (needs no keys; set `BASE` for another deployment). It runs all 18 runs through the public API and rewrites `numbers.json`. One purchase: `node scripts/e2e.mjs mikko "two ciders and a gin"`.

## How it works

```
human ── signs consent ──► shopping agent ─────── A2A (JSON-RPC message/send) ──────► store agent "Kellari"
 (wallet)                  1. fetch store A2A card, read Concordium badge          4. check buyer badge (registry + hash)
                           2. Agent Registry MCP check_badge; on-chain URI          5. consent: signature over this exact order,
                              and SHA-256 of the card must match                       by the agent's owner (or, for the open
                           3. quote_basket; per-item age from ABV                      agent, by whoever it acts for)
                           7. HTTP 402 → x402 exact; payTo must be the             6. anchor a Verify and Access request bound to
                              wallet in the store's badge                              the order; the ZK proof must come from the
                                                                                       consenting account's credential
                                                                                    8. facilitator sponsors fees, settles, checks
                                                                                       the payer, anchors the audit record
                                                                                    ✗  any refusal after an order is open is
                                                                                       anchored as a refusal record
```

- **Agent identity:** five agents in the CIS-8004 Agent Registry (testnet contract 12802,0): store 1651, personal shoppers 1652 to 1654, open shopper 1657. Each A2A card at `/agents/*.json` carries the Concordium badge extension and its SHA-256 is pinned on chain. Both sides call `check_badge` on the Agent Registry MCP server and recompute the hash.
- **Talking:** the store card's `url` is an A2A JSON-RPC endpoint (`/a2a/store`, skills `quote_basket`, `open_order`, `age_proof_presentation`). Payment stays on HTTP 402.
- **Consent:** a personal agent only takes its owner's signature. The open agent's registered card declares a `per-order-consent` skill: it acts for whoever signs, and the age proof must then come from that signer.
- **Age:** Concordium Verify and Access V1 (`@concordium/web-sdk` 12.1), an account-bound `addMinimumAge(18|20)` claim. The request context holds the order hash.
- **Payment:** `@x402/concordium` exact scheme in CCD with a sponsored transaction; the store runs its own facilitator.
- **Planner:** one LLM call turns free text into catalogue searches (cached; a keyword parser takes over if the LLM is unavailable).
- Code: `server/shopper.mjs`, `server/store.mjs`, `server/a2a.mjs`, `server/badge.mjs`, `server/wallet.mjs` (demo personas' wallets), `server/chain.mjs`, `public/app.js` (browser wallet path).

## Real, synthetic, simulated

- **Real:** every testnet transaction, Agent Registry entry, ZK proof and x402 payment; the A2A and MCP calls; the browser-wallet path; the catalogue (Alko's public product list fetched from alko.fi on 2 Dec 2026: names, ABV, prices); the law (Alcohol Act 1102/2017 as amended by 589/2026, Finlex consolidated text read 2 Dec 2026).
- **Synthetic:** the personas Aino, Mikko and Leo, and the identity in our own test wallet. Their identities were issued by Concordium's testnet identity provider with attributes we entered on its test form. Kellari is a fictional shop.
- **Simulated:** the three personas' wallets run on the server so anyone can try without installing anything; **You** uses your real wallet instead. Nothing is shipped. Prices settle in test CCD at 1 CCD per euro.

## Path to production

Finland opens alcohol delivery on **3 Jan 2027** (Alcohol Act amendment 589/2026). The amended s.37 forbids selling or delivering alcohol to anyone under 18, and drinks over 22% ABV to anyone under 20, in shops *and in delivery*.

1. **Who uses it:** web shops that apply for a delivery licence (an 18+ check on every order) and any agent-facing store selling age-limited goods. Ikäraja is store-side middleware: an A2A endpoint plus checks in front of an existing catalogue and checkout.
2. **Wallets:** already works with the Concordium Browser Wallet. The same Verify and Access V1 request is what the Concordium ID app answers; the store side does not change.
3. **Mainnet:** register the agents in the mainnet Agent Registry, fund a sponsor account, and settle in a euro stablecoin token instead of CCD (the x402 Concordium client supports protocol-level token transfers). Fees: **€0.038 per sale** at today's mainnet chain parameters, paid by the store.
4. **Record:** each sale and each refusal leaves an anchored record (request, order hash, payment) that a seller can show a supervisor without keeping ID scans.

## Limits

- From 3 Jan 2027 the person receiving a delivery must also show the courier a photo ID (s.40). This replaces the checkout check, not the doorstep one.
- Tested with the Concordium Browser Wallet (Chrome); not tested with the Concordium ID mobile app.
- Testnet finality makes a purchase take 20 to 60 s.
- The demo personas' keys live on the server; that is a testnet convenience, not a custody design. Run endpoints are rate-limited per IP.
- **SDK finding:** in `@concordium/web-sdk` 12.1.0, `VerificationAuditRecordV1.createChecked` calls its async `compareContexts` without awaiting it (`lib/esm/wasm/VerifiablePresentationV1/audit-record.js`, line 270), so a proof made for one request passes against another. The store compares the context and anchor block hash itself (`sameContext` in `server/store.mjs`); S7 tests it.

## Run your own

Node 22. `npm ci`; create testnet identities and accounts (`scripts/setup/`), put them in `private/`, set `CCD_TESTNET_OWNER_MNEMONIC`, register the agents (`scripts/register-agents.mjs`, `scripts/build-cards.mjs`), then `BASE_URL=https://your.host npm start`. Agent cards must be served at the URIs registered on chain for the badge checks to pass.

Built by Touko Ursin with AI agents (Claude). MIT licence.
