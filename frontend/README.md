# allowance — frontend

Vue 3 + Vite web app for Allowance: landing, plans and checkout, "My wallet"
(one account, every allowance on it), the merchant dashboard, AI agents and a
security page where attacks can be run against a live account.

```bash
cp frontend/.env.example frontend/.env   # optional: add your Blockfrost project id
just frontend                            # http://localhost:5173
```

- **Network** comes from `CARDANO_NETWORK` in the repo-root `.env` (preprod by default).
- **Blockfrost**: put your own project id in `frontend/.env` as `VITE_BLOCKFROST_PROJECT_ID`.
  Left blank, the app uses Koios' public endpoint. Note that a Vite `VITE_*`
  value ends up in the browser bundle, so use a key that is only for this app.
- **Koios** sends no CORS headers, so the app calls it on its own origin under
  `/koios/`; the Vite dev and preview servers forward that path
  (`vite.config.ts`), and so does a Cloudflare Pages function once hosted
  (`functions/koios/[[path]].js`; publish with `just -f frontend/Justfile deploy`
  after `npx wrangler login`). The hosted function also answers repeated reads
  from memory for a few seconds and serves the last good answer, marked
  `x-allowance-cache: stale`, when Koios fails.
- **Live or sandbox**: when `../deployments/<network>.json` exists (written by
  `just deploy`), the app reads the chain and, with a wallet connected, every
  action is a real transaction; without a wallet it shows the deployment's
  demo account, read-only. The header switches to a sandbox that simulates
  everything in the browser. With no deployment file, or with
  `VITE_ALLOWANCE_MODE=demo`, the sandbox is the only mode.
- **Blueprint**: the Transparency page reads `../blueprint/plutus.json` when it exists
  (after `just build`) and shows a hint otherwise.

## Layout

| Path | What |
|---|---|
| `src/wallet/` | CIP-30 browser-wallet connection (raw `window.cardano`). The only module that talks to the wallet; its enabled API is the payer and signer of every transaction. |
| `src/chain/` | Lazy loading of the transaction libraries (~6 MB with WASM, only fetched when needed), the chain provider with its fallbacks and health state, the deployment file and blueprint reading. |
| `src/services/` | `AllowanceService` interface used by every screen. `chain.ts` reads the chain and builds real transactions with the Allowance SDK (`allowance-off-chain`, the off-chain component installed as a package); `sandbox.ts` simulates the same limits in the browser; `ledger.ts` turns the account address's transactions into a history; `requests.ts` carries permission requests as links. |
| `src/lib/period.ts` | Period arithmetic mirroring the on-chain rule (periods anchored at each allowance's start), for display. |
| `src/lib/notify.ts`, `src/components/Toaster.vue` | Notifications for transactions, charges and requests. |
| `src/views/` | Screens. |

## Commands

```bash
just -f frontend/Justfile dev     # dev server
just -f frontend/Justfile build   # type-check + production build
just -f frontend/Justfile test    # unit tests (vitest)
```
