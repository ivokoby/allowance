# Allowance

**Cards can pull money. Wallets can only push. Allowance adds the pull to
Cardano, with a limit the chain enforces.**

You keep your money in an account only you control and write *allowances* on
it: *"this spender may take up to X of this token per period, and only by
paying it to this address"*. One account, many allowances. You add or remove
one with a single signature and can take everything out at any time.

**Live app (preprod):** https://allowance-cardano.pages.dev — it opens on a
real account that is being charged every five minutes, and a sandbox lets you
try every action with no wallet.

**Pitch:** [`pitch/allowance-pitch.pdf`](pitch/allowance-pitch.pdf)

## Team

- Ivo — [@ivokoby](https://github.com/ivokoby) (design, development)

## What it is for

| | Who is the spender | Example |
|---|---|---|
| **Subscriptions** | A merchant | A tool, an API or a publication takes 10 tUSD every 30 days, without asking you to sign again. |
| **Pay per use, with a cap** | A provider, or your AI agent's key | An API bills each request against a weekly budget of 50 tUSD. The agent holds no money: it spends from your account, up to the cap, and only by paying that provider. |
| **Team and DAO budgets** | A contributor or a studio | A treasury (the owner can be a script) lets a studio draw up to 500 tUSD a month. No signing round per invoice. |

## How it works

Two scripts, deployed once and shared by every account:

| Script | What it is | What it enforces |
|--------|------------|------------------|
| [`account`](on-chain/validators/account.ak) | The smart wallet. Every account is a UTxO at this one script, holding an NFT that proves it was created through it. | An account can only be spent with its rule's approval; its rules never change; one account per transaction. |
| [`allowances`](on-chain/validators/allowances.ak) | The rule: the table of allowances of every account ([logic](on-chain/lib/allowance/table.ak)). | Only the owner opens, manages and closes an account. A spender takes at most its row's budget per period, of its row's token, paid to its row's recipient with a receipt, and changes nothing else. Anyone may add funds; nobody else may take any. |

**What comes from contracts-library, and why the wallet is a fork.** The
account keeps the library's smart wallet model as it is: its `WalletDatum`,
its redeemers, its deposit and withdrawal checks, rules delegated to spender
scripts, `signed_m_of_n` authorization and the Settings protocol. It forks the
reference `smart_wallet` validator for one reason: that validator is compiled
once per wallet and asks for its admins' signatures on every spend, and a
recurring charge happens when the payer is not there to sign. In the fork a
spend is authorized by the account's rule alone, and it is no weaker for it:
the rule demands the owner's signature for everything except a charge, a
charge is bound to its row's budget, token, period and recipient, an account
cannot exist without a rule, and its rules can never be replaced. Every
difference is listed at the top of
[`account.ak`](on-chain/validators/account.ak).

A merchant's charging keys live in a contracts-library **Settings** instance.
A subscription names the Settings, not a key, so a merchant replaces a leaked
key with two transactions and no subscriber signs anything. Charges always pay
the merchant's fixed payout address, so a stolen charging key cannot send
money anywhere else.

Every account is at **one address**: one query finds them all, and each
payment carries a **receipt** (account, allowance, period) that a merchant can
reconcile from its own address. Merchants list their plans in an on-chain
**directory**, so no server or registry is needed to find them.

The full specification, with invariants and the threat model, is in
[`spec/allowance.md`](spec/allowance.md). The on-chain suite has 166 tests:
163 examples, most of them attacks that must fail, and 3 properties that
check over random instants, states and amounts that a period never pays more
than its cap.

## Deployed on preprod

Everything below is also in [`deployments/preprod.json`](deployments/preprod.json),
which the command line and the web app read.

| What | Value |
|------|-------|
| `account` script address (every account lives here) | [`addr_test1wqwne8tuzq7v4ts8eyszf5lnz95z7ya576gxsemkdfyqkwglyg7al`](https://preprod.cardanoscan.io/address/addr_test1wqwne8tuzq7v4ts8eyszf5lnz95z7ya576gxsemkdfyqkwglyg7al) |
| `account` script hash = account NFT policy ID | [`1d3c9d7c103ccaae07c92024d3f311682f13b4f6906867766a480b39`](https://preprod.cardanoscan.io/tokenPolicy/1d3c9d7c103ccaae07c92024d3f311682f13b4f6906867766a480b39) (asset name `allowance`) |
| `allowances` rule script hash | `f4c40cf72cb047b6775fcf83821df27a9fcffa9f9dcaa953e050acce` (before its parameter: `5107d9b7…5bc9`) |
| Reference scripts (address nobody can spend from) | [`addr_test1wz05gkkj6q8nwmu86pp4sen25vgfa9a5dusuqddxr7ar47g580wkj`](https://preprod.cardanoscan.io/address/addr_test1wz05gkkj6q8nwmu86pp4sen25vgfa9a5dusuqddxr7ar47g580wkj): `account` at [`4eab355c…07b8#0`](https://preprod.cardanoscan.io/transaction/4eab355c46e514544f3a3165db81115a523b9eeb1bde86fb18e318ca686d07b8), `allowances` at [`9d45b9f9…6376#0`](https://preprod.cardanoscan.io/transaction/9d45b9f9ee2e82c4003c1500efc7da2c14c2082b0e90306d374b3e5c9be46376) |
| Test stablecoin **tUSD** (policy ID) | [`d441227553a0f1a965fee7d60a0f724b368dd1bddbc208730fccebcf`](https://preprod.cardanoscan.io/tokenPolicy/d441227553a0f1a965fee7d60a0f724b368dd1bddbc208730fccebcf) (asset name `tUSD`, 6 decimals; anyone may mint it on testnet) |
| Merchant directory (native script address) | [`addr_test1wrmmm5d5rlpddwedgfuxkrhxh5lxcdxy62y0scmelj0hfpqj3a085`](https://preprod.cardanoscan.io/address/addr_test1wrmmm5d5rlpddwedgfuxkrhxh5lxcdxy62y0scmelj0hfpqj3a085) |
| Demo merchant "Northwind Studio": Settings policy ID | [`6ce242f279170d109aadbe8b6bf58914fd654f88ec74306ac1e333bf`](https://preprod.cardanoscan.io/tokenPolicy/6ce242f279170d109aadbe8b6bf58914fd654f88ec74306ac1e333bf) |
| Its Settings script address | [`addr_test1wpkwyshj0yts6yy64klgk6l43y206e203rk8gvr2c83n80czcar92`](https://preprod.cardanoscan.io/address/addr_test1wpkwyshj0yts6yy64klgk6l43y206e203rk8gvr2c83n80czcar92) |
| Its payout address | [`addr_test1qqk9faum…l0esp`](https://preprod.cardanoscan.io/address/addr_test1qqk9faum9hhk8r7ps0zdgt0jguxflz4frz4a2z3nvww86aatlwwc060h40cydrkelx65xdfh9wj7k2vnzq9y9ertc3uq6l0esp) |
| Its profile token (policy ID) | [`3a191136c28ec3e40bebee825adb7c4af73ba8b4f10ad579f72119f1`](https://preprod.cardanoscan.io/tokenPolicy/3a191136c28ec3e40bebee825adb7c4af73ba8b4f10ad579f72119f1) |

Neither script is parameterised per account, so these are the only addresses
and hashes there are: a new account or a new merchant adds none.

Example transactions, made by `just deploy` and `just agent-demo`:

| Step | Transaction |
|------|-------------|
| Store `account` and `allowances` as reference scripts | [`4eab355c…07b8`](https://preprod.cardanoscan.io/transaction/4eab355c46e514544f3a3165db81115a523b9eeb1bde86fb18e318ca686d07b8), [`9d45b9f9…6376`](https://preprod.cardanoscan.io/transaction/9d45b9f9ee2e82c4003c1500efc7da2c14c2082b0e90306d374b3e5c9be46376) |
| Register the `allowances` rule (once per network) | [`3dc5e5e6…4d85`](https://preprod.cardanoscan.io/transaction/3dc5e5e6efa3b2cf64c676cfeb04ff50dd9a3014dc9db4f76bbdbcec980b4d85) |
| Launch the merchant's Settings | [`45a44070…a344`](https://preprod.cardanoscan.io/transaction/45a44070e2a78bd4adbdc529aa7bb29c22b1bb05df9d0cc761e4d5fdee18a344) |
| Publish its plans in the directory | [`bee79530…c1b9`](https://preprod.cardanoscan.io/transaction/bee7953095ab18704d55b4690d63a2a12969c107300f4ac0b80f839ab5eec1b9) |
| Give the collector its own charging key (propose, apply) | [`5ebe6fcf…1698`](https://preprod.cardanoscan.io/transaction/5ebe6fcf0dea1175ae848182e8d3e4d8221c114d7b952ea84ceaf16e27271698), [`0fef1ad8…b52c`](https://preprod.cardanoscan.io/transaction/0fef1ad8ddd676781e45ef91077cdd6180a7d7306b24849c1aaf2b2e34e8b52c) |
| Subscribe to "live": opens the account with 60 tUSD and its first allowance | [`3fd94c11…906b`](https://preprod.cardanoscan.io/transaction/3fd94c11ac4fa3d16820bf25b18192efc1a6a8f8fcb6d8cad44090966906906b) |
| Add two more subscriptions to the same account, one signature | [`44bbdf04…4961`](https://preprod.cardanoscan.io/transaction/44bbdf04398a1b8dbb07f3192b8b5ffd0c8416c25c239af7fa71023e7ed44961) |
| The collector charges "live" and "pro" | [`e2095547…d07d`](https://preprod.cardanoscan.io/transaction/e20955474046b8f6cee59d6f270adb66c9d33f90bfd481260030e56966b9d07d), [`e1378e5f…1b45`](https://preprod.cardanoscan.io/transaction/e1378e5f160bccc749b7a5dbae65762989578b3be4e5c1e6ee412c4864071b45) |
| The subscriber cancels one subscription; the others go on | [`a7c8e5a1…e6b9`](https://preprod.cardanoscan.io/transaction/a7c8e5a1f61abb0a6cee562848a75057342cb8c4c324e2b369eabeb7b966e6b9) |
| The owner gives an AI agent 50 tUSD a week, on the same account | [`ef662569…3fa0`](https://preprod.cardanoscan.io/transaction/ef662569cc16b2834ddc5a31c8098af2d6046de01a4249e742991d6f395b3fa0) |
| Usage billed: 12, 18 and 15 tUSD (the next 10 tUSD is refused by the rule) | [`01ec8dc2…add8`](https://preprod.cardanoscan.io/transaction/01ec8dc233297d563a27225ce466130c59a48ece4eba3ffe6653d6f2db7aadd8), [`82c876cc…ebff`](https://preprod.cardanoscan.io/transaction/82c876cc3b6c6098e29daad59f1a2efbb88a542ded77f96e2106717e5155ebff), [`2794856c…9ea6`](https://preprod.cardanoscan.io/transaction/2794856c7a57bace5414e8cd786f8dfc1024c4eab2c28bb2766b73f702cd9ea6) |

## Quick start

Runs on Linux (or WSL) and macOS arm64. It needs:

| Tool | Version | Install |
| --- | --- | --- |
| [just](https://just.systems) | 1.43 or newer (1.36 is too old for these Justfiles) | [packages](https://just.systems/man/en/packages.html) |
| Node | 22 | [nodejs.org](https://nodejs.org) |
| [Aiken](https://aiken-lang.org) | 1.1.24 | `aiken` via [aikup](https://aiken-lang.org/installation-instructions) |
| [Yaci DevKit](https://devkit.yaci.xyz) | 0.12 | `npm install -g @bloxbean/yaci-devkit` |

Yaci DevKit is the local devnet the end-to-end test runs on. Without it
`just test` still passes, but it skips that test and says so in its last
lines: install it to run the whole suite.

```bash
just build      # on-chain (writes blueprint/plutus.json), then the off-chain SDK
just test       # Aiken tests, SDK unit tests, and the end-to-end test on a local devnet
just frontend   # the web app on http://localhost:5173
```

The end-to-end test sets the protocol up on a fresh devnet and runs a
merchant, a subscriber with one account holding a subscription and an agent's
budget, a key rotation, top-ups, cancel, withdraw and close. Along the way it
builds every attack of the threat model that can be tried with a transaction
and checks that the scripts refuse it.

The first `just test` on a machine downloads the devnet's components (about
700 MB) before it can start; the test waits up to 15 minutes for that. If it
still stops with `Cluster not found`, start the devnet once with
`just -f devnet/Justfile dev`, stop it with Ctrl-C when it is up, and run
`just test` again.

### Configuration

- [`.env`](.env): `CARDANO_NETWORK=preprod` (shared by every component).
- `off-chain/.env.local` (copy [`off-chain/.env.example`](off-chain/.env.example)):
  only for the command line on a public network: `DEMETER_API_KEY`
  ([Demeter](https://demeter.run)) and the `MNEMONIC` of the merchant's test wallet.
- `frontend/.env` (copy [`frontend/.env.example`](frontend/.env.example)), optional:
  `VITE_BLOCKFROST_PROJECT_ID`. Without it the web app uses the public
  [Koios](https://koios.rest) API, which needs no key. With it, Blockfrost is
  a second source the app falls back to.

Keys and seed phrases only ever go in these gitignored files.

## Web app

`just frontend` serves it. It has two modes, switched in the header:

- **Live**: the chain. Without a wallet you see a real account on preprod,
  read-only, with its allowances, balance and history. Connect a CIP-30 wallet
  set to preprod (Lace, Eternl, …) with test ADA from the
  [faucet](https://docs.cardano.org/cardano-testnets/tools/faucet) and every
  action is a real transaction built in the browser with the Allowance SDK.
- **Sandbox**: the same screens on simulated data, with a simulated collector.
  Every button works with no wallet.

| Page | What it shows |
|------|---------------|
| **Plans** | Every shop in the on-chain directory. Subscribing adds an allowance to the account you already have, or opens one. |
| **My wallet** | One balance, every allowance on it with what is left this period and when it is charged next, requests waiting for your decision, and the activity read from the chain (export as CSV). Add funds, withdraw, cancel, give an agent a budget, close. |
| **Merchants** | A shop's subscribers, what is due, the collector's countdown, the payments received with their receipts (export as CSV), and its charging keys. "Try to overcharge" builds a real over-limit charge and shows the on-chain rule refusing it before anything is signed. |
| **AI agents** | An agent's budget on its owner's account, the usage billed against it, a charge past the budget being refused, and the agent asking its owner for more. |
| **Security** | Four attacks you can run against a live account, what else is refused, what the protocol does not protect, and the scripts on chain. |

Notifications appear when a transaction is submitted and confirmed, when an
allowance is charged, and when someone asks for a budget.

**When the indexer fails.** The app reads through one public indexer, so it is
built not to go blank with it: the browser keeps the last state it read; the
hosted proxy ([`frontend/functions/koios`](frontend/functions/koios)) answers
repeated reads from memory and serves the last good answer, marked as such,
when Koios fails; Blockfrost is a second source when configured. The header
says which of these you are looking at. Hosting: Cloudflare Pages
(`just -f frontend/Justfile deploy`).

## Command line

```bash
just status                         # the protocol, the merchant, plans and every subscription
just deploy                         # set up the network: protocol, merchant, collector, demo account
just collector                      # charge every due subscription, forever
just keeper                         # keep a public demo running next to the collector
just agent-demo                     # an AI agent spends its weekly budget until the chain stops it
just -f off-chain/Justfile --list   # subscribe, unsubscribe, topup, withdraw, close, rotate-key, sweep, …
```

The collector is one Node process with one key. That key can only charge
within each allowance's budget, and only to the merchant's payout address: if
it leaks, `just -f off-chain/Justfile rotate-key` replaces it and nothing was
at risk but charges the subscribers already agreed to. It serves every
merchant in the directory whose Settings lists its key.

There are two ways to host it:

- **A scheduled worker** ([`collector-worker/`](collector-worker)): a
  Cloudflare Worker that wakes once a minute and runs the same pass. Its only
  secret is the collector's key; it reads the chain through Koios, which needs
  no key. This is what charges the demo on preprod, until the end date set
  in its configuration.
- **A process of your own**: Node 22, this repository built with `just build`,
  and `off-chain/.env.local` with `DEMETER_API_KEY` and `COLLECTOR_MNEMONIC`.
  Any host that keeps a process alive is enough.

## How it pays for itself

The contracts take no fee: nothing in them can be switched on later to tax
payments, and a merchant can run its own collector and pay only network fees.

What a merchant would rather not do is keep a process alive, hold a funded hot
key, retry failed charges and reconcile receipts. That is the business: a
**hosted collector**. A merchant adds the service's key to its charging keys;
the service submits the charges and advances the network fees. It never holds
the merchant's money, because every charge pays the merchant's own address.
It bills 0.5% of what it collects through an allowance the merchant grants it,
metered and capped per month, so the service is paid the same way its
customers are.

In this repository: the collector already serves every merchant that lists its
key, and metered, capped allowances are what the agent demo uses. The service
itself is not operated yet.

## Costs

Measured on preprod; details in [`spec/allowance.md`](spec/allowance.md#costs-measured-on-preprod).

- **A charge costs about 0.42 ADA** in network fees whatever the amount, paid
  by whoever charges. About 1.2 ADA more travels with each payment (the
  minimum an output must hold) and lands at the merchant's own address.
- **Opening an account** sets aside about 2.5 ADA, returned on close, and
  registers nothing. Adding an allowance to an existing account locks no new
  deposit.

## Known limits

Listed in [`spec/allowance.md`](spec/allowance.md#known-limits). The main
ones: a charge has a fixed cost, so very small payments are better billed
together; the protocol fee is not enforced on chain; accounts are charged one
per transaction; and the code and the library it builds on (contracts-library
v0.2.0) are pre-release and not audited.

## Repository layout

```
allowance/
├── on-chain/      # Aiken: the account validator, the allowances rule and their tests
├── off-chain/     # TypeScript SDK (browser + Node), command line, collector, end-to-end test
├── collector-worker/  # the collector as a scheduled Cloudflare Worker
├── frontend/      # Vue 3 web app, signs with the user's CIP-30 wallet
├── devnet/        # Yaci DevKit local devnet
├── deployments/   # public data of each network's deployment
├── blueprint/     # CIP-57 blueprint (build artifact)
├── spec/          # protocol specification and threat model
└── pitch/         # the pitch (PDF and its source)
```

## Third-party code

- [contracts-library](https://github.com/input-output-hk/contracts-library)
  (Apache-2.0), used as a dependency (`contracts-library-aiken` and
  `@contracts-library/meshjs`, both v0.2.0): the smart wallet's datum,
  redeemers and checks, authorization, and the Settings protocol.
- [`on-chain/validators/account.ak`](on-chain/validators/account.ak) and
  [`on-chain/lib/allowance/wallet.ak`](on-chain/lib/allowance/wallet.ak) are a
  modified fork of contracts-library's reference `smart_wallet` validator
  (v0.2.0, Apache-2.0). The changes are listed at the top of each file.
- The period arithmetic in
  [`on-chain/lib/allowance/table.ak`](on-chain/lib/allowance/table.ak) is a
  modified fork of contracts-library's `lovelace_spending_period_limit`
  (v0.2.0, Apache-2.0). The changes are listed at the top of the file.
- The project skeleton (Justfiles, devnet component, configuration) was
  generated by [cardano-init](https://github.com/input-output-hk/cardano-init);
  its gift card example was replaced by Allowance.
- Libraries used as dependencies: [MeshJS](https://meshjs.dev),
  [Vue](https://vuejs.org), [reka-ui](https://reka-ui.com),
  [Lucide](https://lucide.dev).
- Figures about Cardano's stablecoin market quoted in the web app and the
  pitch come from the *Cardano DeFi Ecosystem Audit* (AlphaGrowth, September
  2026).
