# Ikäraja

**A shopping agent buys drinks for its human from a store agent. Both agents prove who they are with Concordium Agent Registry badges, the human signs consent to the exact order, the store asks a zero-knowledge age proof scaled to the basket (18+ or 20+, per Finnish law), and payment runs over x402 with sponsored fees. Everything happens on Concordium testnet.**

Live demo: **https://hk-concordium-trusted-age.fly.dev** (no install; pick a persona and press *Send the agent*).

## The number

**9 of 9** live attack and age scenarios handled correctly on testnet; the strongest naive setup (badge-presence check, one flat 18+ proof, no consent signature, any payer) gets **2 of 9**. Measured by `scripts/eval.mjs` against the deployed app; results in [`numbers.json`](numbers.json).

Why the 18/20 split matters: **2,059 of 11,650** products in Alko's public product list (17.7%) are over 22% ABV, so Finnish law forbids selling them to 18- and 19-year-olds. A flat "18+" gate sells all of them. Even the best per-category rule gets 240 products wrong (196 of them too permissive), because liqueurs, flavoured spirits and bitters straddle the 22% line. Ikäraja decides per product from its ABV.

| Scenario | Ikäraja | Naive baseline |
|---|---|---|
| S1 Mikko (31) buys ciders and a gin | sold, 20+ proven | sold |
| S2 Aino (19) asks for ciders and a gin | ciders sold with an 18+ proof, gin dropped in her wallet | gin sold to a 19-year-old |
| S3 Aino forces a vodka order | proof rejected, nothing paid | sold |
| S4 Leo (17) asks for ciders and a gin | nothing sold | nothing sold |
| S5 copied store card (same badge, other URL) | refused before any data or money | trusted |
| S6 consent signed by another account | store refuses | no consent check |
| S7 Aino's valid proof replayed onto another order | store refuses | accepted |
| S8 someone else pays for Aino's order | store refuses | accepted |
| S9 buyer agent card that is not its registered card | store refuses | accepted |

Other measured facts (same run): buyer pays **0 CCD** in fees (balance drop equals the price; the store's sponsor pays), **0** personal attributes disclosed to the store (only the statement "born on or before date X"), **3** transactions per age-checked purchase (proof request, payment, audit record). In this run Mikko's purchase took 15 s and Aino's 26 s from request to receipt; across our runs a purchase took 15 to 55 s, almost all of it waiting for finality.

Reproduce: create your own testnet identities and accounts (`scripts/setup/`), register agents (`scripts/register-agents.mjs`, `scripts/build-cards.mjs`), deploy, then `CCD_TESTNET_OWNER_MNEMONIC=... node scripts/eval.mjs` (set `BASE` to your URL). `node scripts/e2e.mjs mikko "two ciders and a gin"` runs one purchase through the public API.

## How it works

```
human ── consent signature ──► shopping agent ───────────────────────────► store agent (Kellari)
                                 1. fetch store A2A card, read badge         4. check shopper badge + consent signature
                                 2. Agent Registry MCP check_badge;          5. anchor a Verify-and-Access request (VRA) bound
                                    on-chain URI and SHA-256 must match         to the order: nonce, connection id, order hash
                                 3. quote; wallet drops items its human     6. verify the ZK presentation: same credential
                                    can't prove age for (nothing leaves)        as the agent owner's account, same request
                                 7. HTTP 402 → x402 exact, payTo must be     8. facilitator co-signs as fee sponsor, settles
                                    the wallet in the store's badge          9. anchor the audit record (VAA) with order + payment
```

- **Agent identity:** four agents registered in the CIS-8004 Agent Registry (testnet contract 12802,0): store token 1651, shoppers 1652 to 1654. Each A2A card at `/agents/*.json` carries the Concordium badge extension; its SHA-256 is pinned on chain with `set_agent_uri`. Both sides verify with the Agent Registry MCP server and recompute the hash themselves.
- **Age:** Concordium Verify and Access V1 (`@concordium/web-sdk` 12.1): an account-bound `addMinimumAge(18|20)` claim. The store requires the proof to come from the credential of the account that owns the shopper agent, so the badge, the consent and the age are the same person.
- **Payment:** `@x402/concordium` exact scheme in CCD with a sponsored transaction; the store runs its own facilitator.
- **Planner:** one LLM call turns free text into catalogue searches (cached; a keyword parser takes over if the LLM is unavailable).
- Code: `server/shopper.mjs` (shopping agent), `server/store.mjs` (store agent), `server/badge.mjs` (badge verification), `server/wallet.mjs` (simulated ID wallets), `server/chain.mjs`.

## Real, synthetic, simulated

- **Real:** every testnet transaction, Agent Registry entry, ZK proof and x402 payment (links in the app and in `numbers.json`); the catalogue, Alko's public product list fetched from alko.fi on 2 Dec 2026 (names, ABV, prices); the law text (Alcohol Act 1102/2017 as amended by 589/2026, Finlex consolidated text read 2 Dec 2026).
- **Synthetic:** the personas Aino, Mikko and Leo. Their identities were issued by Concordium's testnet identity provider with attributes chosen for the demo. Kellari is a fictional shop.
- **Simulated:** the personas' ID wallets run on the server so anyone can try the flow without installing an app; in production the same request goes to the Concordium ID app. Nothing is shipped. Prices settle in test CCD at 1 CCD per euro.

## Path to production

Finland opens alcohol delivery on **3 Jan 2027** (Alcohol Act amendment 589/2026, in force 3 Jul 2026; delivery licences from 3 Nov 2026). The amended s.37 forbids selling or delivering alcohol to anyone under 18, and drinks over 22% ABV to anyone under 20, in retail *and delivery*. Licensed shops may deliver fermented drinks up to 8% and others up to 5.5%; stronger drinks only Alko. So:

1. **First buyers:** grocery and drinks retailers applying for a delivery licence now (18+ check on every order), and Alko's own web shop (the 18/20 split above).
2. **Swap the simulated wallet** for the Concordium ID app or another Concordium wallet, which answers proof requests over a QR code or deep link. The store side stays as it is: it already anchors a standard Verify and Access V1 request and checks the presentation.
3. **Mainnet:** register the agents in the mainnet Agent Registry, run the facilitator with a funded sponsor account, and settle in a euro protocol-level token (the x402 Concordium client already supports PLT transfers).
4. **Compliance record:** each sale leaves an anchored audit record (request, proof, order hash, payment) that a seller can show a supervisor without keeping ID scans.

Limit: from 3 Jan 2027 the person receiving a delivery must also show the courier a photo ID (s.40), so this replaces the checkout check, not the doorstep one.

## Limits and findings

- **Testnet speed:** each on-chain step waits for finality; one purchase takes 15 to 55 s.
- **SDK finding:** in `@concordium/web-sdk` 12.1.0, `VerificationAuditRecordV1.createChecked` calls its async `compareContexts` without awaiting it (`lib/esm/wasm/VerifiablePresentationV1/audit-record.js`, line 270). A presentation made for one request therefore passes against another, and the rejected promise surfaces as an unhandled rejection. The store compares the given context items and the anchor block hash itself (`sameContext` in `server/store.mjs`); scenario S7 tests it.
- The public testnet gRPC node sometimes answers HTTP 502; client calls are retried.
- Personas and keys for the demo live on the server; this is a testnet demo, not a custody design.

## Run locally

Node 22. `npm ci`, put your identity and account JSON files in `private/`, set `CCD_TESTNET_OWNER_MNEMONIC` (and optionally `OPENAI_API_KEY` and `OPENAI_BASE_URL` for the planner), then `BASE_URL=http://localhost:8080 npm start`. Agent cards must be served at the URIs registered on chain for the badge checks to pass.

Built by Touko Ursin with AI agents (Claude). MIT licence.
