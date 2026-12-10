# allowance — frontend

Vue 3 + Vite web app for Allowance: landing, checkout, "My subscriptions",
merchant panel and an on-chain transparency page.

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
  (`vite.config.ts`), and so does the Cloudflare Worker that hosts the built app
  (`worker/index.js`, `wrangler.jsonc`; publish with `just -f frontend/Justfile deploy`
  after `npx wrangler login`).
- **Real or demo**: when `../deployments/<network>.json` exists (written by
  `just deploy`), every action is a real transaction; otherwise, or with
  `VITE_ALLOWANCE_MODE=demo`, the app simulates them in the browser.
- **Blueprint**: the Transparency page reads `../blueprint/plutus.json` when it exists
  (after `just build`) and shows a hint otherwise.

## Layout

| Path | What |
|---|---|
| `src/wallet/` | CIP-30 browser-wallet connection (raw `window.cardano`). The only module that talks to the wallet; its enabled API is the payer and signer of every transaction. |
| `src/chain/` | Lazy loading of the transaction libraries (~6 MB with WASM, only fetched when needed), the chain provider, the deployment file and blueprint reading. |
| `src/services/` | `AllowanceService` interface used by every screen. `chain.ts` builds real transactions with the Allowance SDK (`allowance-off-chain`, the off-chain component installed as a package); `demo.ts` simulates the same limits in the browser. |
| `src/lib/period.ts` | Period arithmetic mirroring `token_period_limit` (periods anchored at the subscription start), for display. |
| `src/views/` | Screens. |

## Commands

```bash
just -f frontend/Justfile dev     # dev server
just -f frontend/Justfile build   # type-check + production build
just -f frontend/Justfile test    # unit tests (vitest)
```
