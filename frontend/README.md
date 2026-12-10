# allowance — frontend

Vue 3 + Vite web app for Allowance: landing, checkout, "My subscriptions",
merchant panel and an on-chain transparency page.

```bash
cp frontend/.env.example frontend/.env   # optional: add your Blockfrost project id
just frontend                            # http://localhost:5173
```

- **Network** comes from `CARDANO_NETWORK` in the repo-root `.env` (preprod by default).
- **Blockfrost**: put your own project id in `frontend/.env` as `VITE_BLOCKFROST_PROJECT_ID`.
  Left blank, the app falls back to Koios' public endpoint. Note that a Vite `VITE_*`
  value ends up in the browser bundle, so use a key that is only for this app.
- **Blueprint**: the Transparency page reads `../blueprint/plutus.json` when it exists
  (after `just build`) and shows a hint otherwise.

## Layout

| Path | What |
|---|---|
| `src/wallet/` | CIP-30 browser-wallet connection (raw `window.cardano`, no MeshJS). The only module that talks to the wallet. |
| `src/chain/` | Lazy loading of `@meshsdk/core` + `@contracts-library/meshjs` (~6 MB with WASM, only fetched when needed) and blueprint reading. |
| `src/services/` | `AllowanceService` interface used by every screen. `demo.ts` simulates the same limits the validators enforce, in the browser. |
| `src/lib/period.ts` | Period arithmetic mirroring `token_period_limit` (periods anchored at the subscription start). |
| `src/views/` | Screens. |

The demo service is a stand-in while the off-chain transaction builders are
written; swapping it for the on-chain implementation is a one-line change in
`src/services/index.ts`.

## Commands

```bash
just -f frontend/Justfile dev     # dev server
just -f frontend/Justfile build   # type-check + production build
just -f frontend/Justfile test    # unit tests (vitest)
```
