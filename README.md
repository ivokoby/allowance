# Allowance

**Non-custodial recurring payments on Cardano.** A subscriber keeps the money
in their own smart wallet and gives a merchant a narrow permission: *"you may
take up to X of this token per period, and only pay it to yourself"*. The
subscriber can top up or cancel at any time and gets everything back. The same
mechanism gives an AI agent a weekly budget it cannot exceed.

Card subscriptions work because the merchant can pull money; crypto wallets
only push. Allowance adds the "pull" without giving anyone custody: the limit
is enforced by the chain, not by the merchant's goodwill.

**Live app (preprod):** https://allowance-cardano.pages.dev

## Team

- Ivo — [@ivokoby](https://github.com/ivokoby) (design, development)

## How it works

Each subscription is a **smart wallet** from IOG's
[contracts-library](https://github.com/input-output-hk/contracts-library),
created by the subscriber with these rules:

| Rule | Kind | What it enforces |
|------|------|------------------|
| `token_period_limit` (**ours**) | spender (withdraw-0) | At most `price` of one token per `interval`, periods counted from the subscription start; no ADA or other asset may leave. |
| `full_recipient_allow_list` | spender (library) | Every output of a charge goes to the merchant's address. |
| `asset_deposit_allow_list` | depositor (library) | Only the payment token can be deposited, so nobody can stuff the wallet with junk. |
| `admin` = subscriber | wallet | Only the subscriber can close the wallet (cancel) and recover every asset and deposit. |
| member = merchant (Settings) | wallet | The merchant's key may sign charges, nothing else. |

A subscription also leaves a small **notice** at the merchant's address, so
the merchant (and its collector) can find it. Readers never trust a notice:
they re-derive the wallet and its scripts from the plan and check them on
chain. The full specification, with the threat model, is in
[`spec/allowance.md`](spec/allowance.md).

A charge may also take **part** of the period's budget: several usage charges
fit in one period as long as their sum stays within the price. That is how an
API provider bills an AI agent per task, against a weekly budget its owner set.

Merchants list themselves in an on-chain **directory**, so any app can find
them without a server: one transaction launches the merchant's Settings and
publishes its plans as a UTxO at an address nobody can spend from. The profile
carries a token that only the merchant's key can mint, so readers know who
published it; a newer profile replaces an older one.

Seven transactions cover the whole life of a subscription: open a shop
(Settings + directory), publish new plans, subscribe, charge, top up, cancel,
and mint test tUSD.

## Deployed on preprod

Everything below is also in [`deployments/preprod.json`](deployments/preprod.json),
which the CLI and the web app read.

| What | Value |
|------|-------|
| Test stablecoin **tUSD** (policy ID) | [`d441227553a0f1a965fee7d60a0f724b368dd1bddbc208730fccebcf`](https://preprod.cardanoscan.io/tokenPolicy/d441227553a0f1a965fee7d60a0f724b368dd1bddbc208730fccebcf) (asset name `tUSD`, 6 decimals; anyone may mint it on testnet) |
| Merchant Settings (policy ID) | [`6ce242f279170d109aadbe8b6bf58914fd654f88ec74306ac1e333bf`](https://preprod.cardanoscan.io/tokenPolicy/6ce242f279170d109aadbe8b6bf58914fd654f88ec74306ac1e333bf) |
| Merchant Settings (script address) | [`addr_test1wpkwyshj0yts6yy64klgk6l43y206e203rk8gvr2c83n80czcar92`](https://preprod.cardanoscan.io/address/addr_test1wpkwyshj0yts6yy64klgk6l43y206e203rk8gvr2c83n80czcar92) |
| Merchant payout address | [`addr_test1qqk9faum…l0esp`](https://preprod.cardanoscan.io/address/addr_test1qqk9faum9hhk8r7ps0zdgt0jguxflz4frz4a2z3nvww86aatlwwc060h40cydrkelx65xdfh9wj7k2vnzq9y9ertc3uq6l0esp) |
| Merchant notice address | [`addr_test1vqk9faum9hhk8r7ps0zdgt0jguxflz4frz4a2z3nvww86acdszjr6`](https://preprod.cardanoscan.io/address/addr_test1vqk9faum9hhk8r7ps0zdgt0jguxflz4frz4a2z3nvww86acdszjr6) |
| `token_period_limit` script hash (before parameters) | `7670c0ae3b0e386901ed750f9c825803ac53cdbfd2f94ed8f5bdc02c` |
| Merchant directory (native script address) | [`addr_test1wrmmm5d5rlpddwedgfuxkrhxh5lxcdxy62y0scmelj0hfpqj3a085`](https://preprod.cardanoscan.io/address/addr_test1wrmmm5d5rlpddwedgfuxkrhxh5lxcdxy62y0scmelj0hfpqj3a085) |
| Northwind's profile token (policy ID) | [`3a191136c28ec3e40bebee825adb7c4af73ba8b4f10ad579f72119f1`](https://preprod.cardanoscan.io/tokenPolicy/3a191136c28ec3e40bebee825adb7c4af73ba8b4f10ad579f72119f1) |

The smart wallet and the rules are **parameterised per subscription** (by the
wallet, the token, the price, the interval and the start), so every
subscription has its own addresses and hashes. The demo subscription to the
"live" plan (1 tUSD every 5 minutes):

| What | Value |
|------|-------|
| Smart wallet (script address) | [`addr_test1wzc439qcgxfxvdnl5mrprmtnjpv63w8w48gf7kdccynt3mqv3yf8r`](https://preprod.cardanoscan.io/address/addr_test1wzc439qcgxfxvdnl5mrprmtnjpv63w8w48gf7kdccynt3mqv3yf8r) |
| Smart wallet NFT (policy ID) | [`b1589418419266367fa6c611ed739059a8b8eea9d09f59b8c126b8ec`](https://preprod.cardanoscan.io/tokenPolicy/b1589418419266367fa6c611ed739059a8b8eea9d09f59b8c126b8ec) |
| Its `token_period_limit` (script hash) | `4d1d543a571e4aeb56e3c91891bcc94479179c2dc6ab98b1ce37d461` |

Example transactions, made by `just deploy`:

| Step | Transaction |
|------|-------------|
| Launch the merchant's Settings | [`45a44070…a344`](https://preprod.cardanoscan.io/transaction/45a44070e2a78bd4adbdc529aa7bb29c22b1bb05df9d0cc761e4d5fdee18a344) |
| Mint 100 tUSD for a test subscriber | [`edb185a8…0845`](https://preprod.cardanoscan.io/transaction/edb185a8a95eec7f1177ea1328a2285548f48d2612b1a96228d68e791f410845) |
| Subscribe to "live" with 5 tUSD | [`c63d8698…8836`](https://preprod.cardanoscan.io/transaction/c63d8698efd5b52fe762b9e59c3931b926bfb829f79cf9feea4d669936f28836) |
| Charge it (merchant) | [`e0b56e79…9d02`](https://preprod.cardanoscan.io/transaction/e0b56e790b51d161d3c6eed33de743a5ae47f08bf9460b6103db050e633c9d02) |
| Subscribe to "pro" with 10 tUSD | [`ceea85af…d6fe`](https://preprod.cardanoscan.io/transaction/ceea85af0e6d1fa79f122265bff5af88f627e868aeab0c35eebe57190ccbd6fe) |
| Cancel it (subscriber gets everything back) | [`a43b9e06…5795`](https://preprod.cardanoscan.io/transaction/a43b9e06b3b2be45da29d659e56be9dacfac7195a55e9c88b90339b892465795) |
| Publish Northwind's plans in the directory | [`e195963f…0529`](https://preprod.cardanoscan.io/transaction/e195963f02d711ad2caae7df7358a5cf55d7eecdabe3e5a2f7b293ea282a0529) |
| Open a second shop, "Atlas API", from a fresh wallet (Settings + directory, one tx) | [`1dd11499…d580`](https://preprod.cardanoscan.io/transaction/1dd11499fb98cf36b0fd6e486d13120881cacb738e2eb5ac579d0d51ba5ed580) |
| Subscribe to Atlas' 5-minute plan, found through the directory | [`20595d2c…498f`](https://preprod.cardanoscan.io/transaction/20595d2c87e8519c5e004d21002c93d51c9fe20c54f53ab89005f70c2e0b498f) |
| Atlas charges it | [`9479d503…cb36`](https://preprod.cardanoscan.io/transaction/9479d503f3d77a71232ab77fb5be3ceff2ee9dde8d5024dda661205f1260cb36) |
| AI agent: its owner opens a 50 tUSD/week budget with Northwind (`just agent-demo`) | [`0705b36e…9980`](https://preprod.cardanoscan.io/transaction/0705b36eabfe02695cfc8b24dbef94c066da97224e7100f3cca8de862b2e9980) |
| Usage billed: 12, 18 and 15 tUSD (the next 10 tUSD is refused by the rule) | [`40df5fef…1609`](https://preprod.cardanoscan.io/transaction/40df5fef389642c0606487d5f1800db059795a4e16d3ad5582f08ae228a01609), [`57487104…1042`](https://preprod.cardanoscan.io/transaction/57487104233ac89f6032431e6080479955966192ca9281e58e3cb5f9cbd71042), [`2b059946…cfcd`](https://preprod.cardanoscan.io/transaction/2b0599467abf989185ca53d238838684cc52f72f01d545f45df208b39c71cfcd) |

## Quick start

Runs on Linux (or WSL). Needs [just](https://just.systems), Node 22 and
[Aiken](https://aiken-lang.org) 1.1.24; the end-to-end test downloads and runs
a local [Yaci DevKit](https://devkit.yaci.xyz) devnet.

```bash
just build      # on-chain (writes blueprint/plutus.json), then the off-chain SDK
just test       # Aiken tests, SDK unit tests, and the end-to-end test on a local devnet
just frontend   # the web app on http://localhost:5173
```

The end-to-end test creates a merchant and a subscription on a fresh devnet,
charges, tops up, cancels, and checks that nine attacks are refused by the
validators (second charge in a period, charge over the price, forged state,
backdated start, junk deposit, merchant closing the wallet, payout to someone
else, ADA taken out, signer who is not the merchant).

### Configuration

- [`.env`](.env): `CARDANO_NETWORK=preprod` (shared by every component).
- `off-chain/.env.local` (copy [`off-chain/.env.example`](off-chain/.env.example)):
  only for the command line on a public network: `DEMETER_API_KEY`
  ([Demeter](https://demeter.run)) and the `MNEMONIC` of the merchant's test wallet.
- `frontend/.env` (copy [`frontend/.env.example`](frontend/.env.example)), optional:
  `VITE_BLOCKFROST_PROJECT_ID`. Without it the web app uses the public
  [Koios](https://koios.rest) API, which needs no key.

Keys and seed phrases only ever go in these gitignored files.

## Web app

`just frontend` serves the app. Connect a CIP-30 wallet set to preprod (Lace,
Eternl, …) with some test ADA from the
[faucet](https://docs.cardano.org/cardano-testnets/tools/faucet) and a
collateral UTxO set in the wallet.

- **Subscribe**: pick a plan, mint test tUSD with one click if you have none,
  choose how many periods to pre-fund, sign.
- **My subscriptions**: what each merchant may still take this period, the
  charge history read from the chain, top up, cancel.
- **Merchant**: every shop in the directory, its subscribers, what is due,
  charge (with the merchant's wallet) and "Try 2×", which builds a charge of
  twice the price and shows the on-chain rule refusing it during script
  evaluation, before anything is signed.
- **Open your shop**: any wallet becomes a merchant with its own plans in one
  signed transaction, and shows up for everyone.
- **AI agents**: an agent's weekly budget read from the chain, the usage the
  provider billed against it, and a button that bills past the budget so the
  rule can refuse it.
- **Transparency**: the scripts behind it.

Every action is a real preprod transaction built in the browser with the
Allowance SDK. Koios' public API sends no CORS headers, so the app calls it on
its own origin under `/koios/`, which the dev server forwards. Hosted on
Cloudflare Pages, a small function does the same
(`frontend/functions/koios/`, `just -f frontend/Justfile deploy`). With no deployment file for the network (or
`VITE_ALLOWANCE_MODE=demo`), the app runs on simulated data instead.

## Merchant command line

```bash
just status                         # plans and subscriptions, read from the chain
just deploy                         # launch the merchant, plans and a demo subscription
just collector                      # charge every subscription when it is due, forever
just -f off-chain/Justfile publish  # publish the deployment's plans in the directory
just agent-demo                     # an AI agent spends its weekly budget until the chain stops it
just -f off-chain/Justfile charge all
just -f off-chain/Justfile --list   # subscribe, topup, cancel, token-mint, …
```

The collector holds the merchant key, so it can only charge within each
subscriber's rules: if it leaks, the loss is bounded to one period's price per
wallet.

## Repository layout

```
allowance/
├── on-chain/      # Aiken: token_period_limit and its tests (writes blueprint/plutus.json)
├── off-chain/     # TypeScript SDK (browser + Node), CLI, collector, e2e test (MeshJS)
├── frontend/      # Vue 3 web app, signs with the user's CIP-30 wallet
├── devnet/        # Yaci DevKit local devnet
├── deployments/   # public data of each network's deployment
├── blueprint/     # CIP-57 blueprint (build artifact)
└── spec/          # protocol specification and threat model
```

## Business model

The merchant pays a fee of **0.5% per successful charge**; subscribers pay
nothing beyond network fees and get their deposits back on cancel. In this
version the fee is not enforced on chain; the plan is to add the protocol's
address as a second allowed recipient, capped by the same rule.

## Known limits

Listed in [`spec/allowance.md`](spec/allowance.md#known-limits): for example a
charge costs the merchant about 0.8 ADA in fees, a subscription locks about
9 ADA of refundable deposits, and the libraries it builds on
(contracts-library v0.2.0) are pre-release and not audited.

## Third-party code

- [contracts-library](https://github.com/input-output-hk/contracts-library) (Apache-2.0), used as a dependency (`contracts-library-aiken` and `@contracts-library/meshjs`): smart wallet, Settings, `full_recipient_allow_list`, `asset_deposit_allow_list`.
- `on-chain/lib/allowance/token_period_limit_logic.ak` and `on-chain/validators/token_period_limit.ak` are a modified fork of contracts-library's `lovelace_spending_period_limit` withdrawal script (v0.2.0, Apache-2.0). The changes are listed at the top of the logic module and in [`spec/allowance.md`](spec/allowance.md).
- The project skeleton (Justfiles, devnet component, configuration) was generated by [cardano-init](https://github.com/input-output-hk/cardano-init); its gift card example was replaced by Allowance.
- Libraries used as dependencies: [MeshJS](https://meshjs.dev), [Vue](https://vuejs.org), [reka-ui](https://reka-ui.com), [Lucide](https://lucide.dev).
