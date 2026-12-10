# Allowance protocol

## Overview

Allowance brings **recurring payments** (subscriptions, retainers, budgets) to
Cardano **without custody**. A subscriber keeps the money in their own
**smart wallet** from IOG's
[contracts-library](https://github.com/input-output-hk/contracts-library) and
gives a merchant a narrow permission: *"you may take up to X of this token per
period, and only pay it to yourself"*. The subscriber can cancel at any time
and get everything back.

A subscription is a smart wallet whose `spenders` (scripts that must approve
every payout) encode the plan:

- **`token_period_limit`** (ours): at most `max_spend` units of one token per
  `interval`, with periods counted from the subscription start, and nothing
  else (no lovelace, no other token) may leave the wallet.
- **`full_recipient_allow_list`** (contracts-library): every output that
  leaves the wallet on a charge must go to the merchant's address.

and whose `depositors` (scripts that must approve every top-up) hold one rule:

- **`asset_deposit_allow_list`** (contracts-library): only the payment token
  (and ADA) may be deposited, so nobody can stuff the wallet with junk tokens.

Nobody but the subscriber can close the wallet, and nobody, the merchant
included, can move more than the plan allows.

## Actors

| Actor      | Role in the smart wallet | Can |
|------------|--------------------------|-----|
| Subscriber | `admin` of the wallet (their key) | Create the wallet, deposit, close it (gets every asset and the script deposits back), change its rules. |
| Merchant   | Member of the wallet's `WalletConfig` (`threshold: 1`), held in a Settings instance | Charge (`Spend`) within the rules. Pays the transaction fee. |
| Collector  | A merchant backend holding the merchant key | Submits the charges when they are due. It has the merchant's power and nothing more. |
| Anyone     | — | Top up a wallet (`Deposit`), if its depositor rules allow it. |

Cardano scripts never run on their own: every charge is a transaction someone
submits. That is the collector's job; the merchant dashboard also offers a
manual "charge now" button.

## Assets

- **Wallet NFT**: identifies each smart wallet UTxO (contracts-library).
- **Payment token**: the token the plan is priced in. On preprod there is no
  official USD stablecoin, so the demo uses **tUSD**, a test token minted by
  this project (its policy is described in the off-chain code and its policy
  id is listed in the README).
- **Lovelace**: the wallet UTxO keeps its min-UTxO lovelace; each registered
  spender script also locks a stake registration deposit (2 ADA on preprod),
  refunded when the script is unregistered on `Close`.

## Validators

### `token_period_limit` (withdraw-0 spender script)

A fork of contracts-library's `lovelace_spending_period_limit` (Apache-2.0).
It runs as a zero-amount reward withdrawal from its own stake credential,
which the smart wallet requires on every `Spend`.

**Parameters** (one script instance per wallet):

| Parameter | Type | Meaning |
|-----------|------|---------|
| `wallet` | `Credential` | Payment credential of the smart wallet (a script). |
| `wallet_token_name` | `AssetName` | Asset name of the wallet NFT. |
| `policy_id`, `asset_name` | `PolicyId`, `AssetName` | The payment token. |
| `interval` | `Int` | Period length, POSIX ms (e.g. 30 days; 5 minutes in the demo). |
| `max_spend` | `Int` | Maximum token units per period (the price). |
| `anchor` | `Int` | Subscription start, POSIX ms. Period *k* is `[anchor + k·interval, anchor + (k+1)·interval)`. |

**State** (stored under the script hash in the wallet datum's `spenders` map):
`TokenPeriodState { period, acc_spend }`, where `period` is the end of the
last charged period (`0` = never charged) and `acc_spend` is what was paid out
in it.

**`publish`**: registering the stake credential requires

- valid parameters (`interval > 0`, `max_spend ≥ 0`, `anchor ≥ 0`);
- a **recent anchor**: the registering transaction has a finite upper validity
  bound `upper ≤ anchor + 600 000` (10 minutes). The ledger only accepts a
  transaction before its upper bound, so the subscription cannot start more
  than 10 minutes in the past. A future `anchor` is allowed (a free trial);
- the initial state `{ period: 0, acc_spend: 0 }` in the new wallet datum.

Unregistering is only accepted when the script leaves the wallet
(contracts-library's `reference_publish`).

**`withdraw`** (each charge). With `lower`/`upper` the validity bounds and
`outflow` the wallet's net outflow (inputs minus outputs over the NFT-bearing
wallet UTxOs):

1. Both bounds are finite and `lower ≥ anchor`.
2. `period = anchor + ((lower − anchor) / interval + 1) · interval`, and the
   whole validity range lies in `[period − interval, period)`.
3. `period ≥ state.period` (no charging a past period).
4. `spend = outflow` of the payment token, `spend ≥ 0`.
5. `acc = state.acc_spend + spend` if `period == state.period`, else `spend`;
   `acc ≤ max_spend`.
6. No other asset (lovelace included) has a positive net outflow.
7. The wallet output datum stores exactly `{ period, acc_spend: acc }`.

### Smart wallet and Settings (contracts-library, unchanged)

Used as shipped: the wallet spending validator and its NFT minting policy, the
Settings protocol that holds each merchant's `WalletConfig`,
`full_recipient_allow_list` and `asset_deposit_allow_list`. See the
contracts-library specification.

Two properties of these scripts shape the transactions:

- `full_recipient_allow_list` checks **every** output that does not go back to
  the wallet, not only the payout. The merchant's change output is one of
  them, so the merchant signs, pays the fee and receives the payout with **one
  address**: the one in the allow list.
- On a `Spend` the core wallet does not let the wallet's lovelace grow, and our
  rule does not let it shrink. The wallet datum grows by a few bytes on the
  first charge (the state goes from `{0, 0}` to real numbers), which raises its
  min-UTxO. A wallet created with the bare minimum would therefore fail its
  first charge; wallets are created with a fixed **3 ADA**, refunded on
  `Close`.

## Transactions

Built by the off-chain SDK (`off-chain/src/allowance/transactions.ts`). Every
transaction is returned unsigned: a browser wallet (CIP-30) or a mnemonic
signs it. Times come from the chain (the latest block), not the local clock.

1. **Merchant onboarding** (signed by the merchant): launch a Settings
   instance whose `WalletConfig` is `{ members: [merchant key hash],
   threshold: 1 }`. The plans (token, price, interval, payout address) are
   published off-chain in `deployments/<network>.json`.
2. **Subscribe** (signed by the subscriber, the wallet's admin):
   - spends one of the subscriber's UTxOs as the wallet's one-shot seed;
   - mints the wallet NFT and registers the three rules (`token_period_limit`,
     `full_recipient_allow_list`, `asset_deposit_allow_list`), so their
     `publish` handlers run;
   - outputs the wallet: 3 ADA, the NFT, the deposit (for example three
     periods' worth) and the datum
     `spenders = [token_period_limit ↦ {0, 0}, full_recipient_allow_list ↦ 0]`,
     `depositors = [asset_deposit_allow_list ↦ 0]`;
   - outputs a **notice** at the merchant's notice address (see below);
   - is valid until `anchor + 9 min`, where `anchor` is the start of the slot
     the chain is in, so the rule's recent-anchor check passes.
3. **Charge** (signed by the merchant, fee paid by the merchant): spend the
   wallet UTxO with the merchant's Settings UTxO as a reference input, pay
   exactly the plan's price to the merchant, continue the wallet with the same
   lovelace and NFT and the new state, and invoke both spender scripts. The
   validity range starts at the chain's time and ends at most 2 minutes later,
   and always before the current period ends. The SDK charges the full price
   once per period, or nothing (for example when the balance is short).
4. **Top up**: `Deposit` more of the token, with the same datum; anyone can.
   The deposit rule refuses any other token.
5. **Cancel** (signed by the subscriber): `Close` burns the NFT, unregisters
   the three rules (refunding their deposits) and sends everything to the
   subscriber.

### Finding subscriptions: notices

Each subscription lives at its own script address, which nobody can guess.
The subscribe transaction therefore also leaves a small UTxO (about 1.2 ADA)
at the merchant's **notice address**, the enterprise address of the merchant's
key, with the inline datum

`Notice = Constr 0 [version (1), plan_id, seed_tx_hash, seed_index, admin, anchor]`.

With the plan, a notice is enough to re-derive every script of the
subscription. Readers (the collector, the web app, anyone) **never trust a
notice**: they re-derive the wallet address and the three script hashes, and
accept the subscription only if a wallet UTxO with the NFT exists there and its
datum lists exactly those hashes, in that order, with the library rules'
`0` marker. A fake or spam notice costs its sender ADA and is ignored. A wallet
whose subscriber changed its rules (`UpdatePermissions`) no longer matches and
is no longer charged.

### Finding merchants: the directory

A merchant publishes its plans so that any app can list it and let people
subscribe, without a configuration file or a server. A **profile** is a UTxO
at the directory address with the inline datum

`Profile = Constr 0 [version (1), name, key_hash, payout_address, settings_seed_tx,
settings_seed_index, token_policy, token_name, [Constr 0 [plan_id, title,
description, price, interval, suggested_periods]], published_at]`

and one **profile token**, minted under the native policy `sig(key_hash)`.

- The directory address belongs to a native script that can never be
  satisfied (a signature by a key that is only a hash of a label, in a
  transaction that expired before slot 0), so nobody can move or delete a
  profile, and the address holds nothing but Allowance profiles.
- Only the merchant's key can mint its profile token, so a profile that holds
  `sig(key_hash)`'s token was published by that key. Readers also require the
  payout address to belong to the same key, and (in the web app) the
  merchant's Settings UTxO to exist.
- A merchant updates its plans by publishing a newer profile; readers take the
  one with the highest `published_at` per key. Subscriptions are unaffected:
  each one is bound to the plan it was created with.
- Opening a shop is one transaction: the Settings launch and the first profile.

The directory is a convenience for discovery. It grants nothing: what a
merchant may charge is still decided only by each subscriber's wallet rules.

### Collector

Cardano scripts never run on their own, so the merchant runs a collector
(`just collector`): every 20 s it reads the notices, verifies each subscription
and submits the charges that are due, one at a time, waiting for each to be
confirmed. Its key has the merchant's power and nothing more: it can only
charge within each subscription's rules and only to the merchant's address.

## Invariants

- **I1 · Budget.** For every period *k*, the tokens paid out of the wallet
  with a validity range inside period *k* total at most `max_spend`.
- **I2 · Nothing earlier than agreed.** Before `anchor + (n − 1)·interval`, at
  most `(n − 1)·max_spend` has left the wallet. In particular, a new
  subscriber cannot be charged twice in a row right after subscribing, which a
  fixed calendar grid would allow.
- **I3 · Only the token.** A charge cannot reduce the wallet's lovelace or any
  other asset.
- **I4 · Only to the merchant.** Every payout goes to an allow-listed address
  (`full_recipient_allow_list`).
- **I5 · Exit.** The subscriber can always `Close` and recover all assets and
  the script deposits; the merchant cannot block it.
- **I6 · No catch-up.** Missed periods do not accumulate: a late charge gets
  one period's budget.

## Threats and how they are handled

| Attack | Handled by | Test |
|--------|------------|------|
| Charge more than the price in a period, or twice | I1, rule step 5 | `over_cap_in_one_charge_rejected`, `second_charge_in_same_period_rejected` |
| Collect several missed periods at once | I6, rule step 5 | `missed_periods_cannot_be_collected_at_once` |
| Validity range across a period end, unbounded, or backdated | rule steps 1–3 | `validity_range_crossing_period_end_rejected`, `unbounded_validity_range_rejected`, `backdated_charge_rejected` |
| Charge before the subscription starts | rule step 1 | `charge_before_anchor_rejected` |
| Backdate the subscription start to charge twice in a row | `publish`: recent anchor | `publish_register_with_backdated_anchor_rejected`, `publish_register_past_the_anchor_limit_rejected`, `publish_register_without_upper_bound_rejected`, `anchor_recent_*` |
| Unregister the rule out of band to block charges | `publish`: only when leaving | `publish_unregister_while_still_listed_rejected` |
| Fill the wallet with junk tokens until a charge no longer fits in a transaction | `asset_deposit_allow_list` | end-to-end tests |
| Double charge around a calendar boundary | anchored periods | `grid_boundary_does_not_reset_the_budget` |
| Take ADA or other tokens | I3, rule step 6 | `lovelace_outflow_rejected`, `other_token_outflow_rejected` |
| Forge or drop the state | rule step 7 | `understated_spend_in_new_state_rejected`, `wrong_period_in_new_state_rejected`, `missing_state_in_output_rejected` |
| Hide funds in a decoy output at the wallet address | NFT-bearing outputs only | `decoy_output_without_nft_counts_as_outflow` |
| Pay someone else | I4, `full_recipient_allow_list` | library tests; end-to-end tests |
| Merchant Settings with an invalid threshold | charges fail (funds stay safe) | documented, not a loss of funds |
| A subscriber registers cheaper rules, or changes them later | off-chain verification of every hash before serving and before each charge | `allowance.test.ts` |
| Fake or spam notices | off-chain verification; each notice costs its sender ADA | `allowance.test.ts` |
| Impersonate a merchant in the directory | profile token minted only by the merchant's key; payout address must be that key's | `directory.test.ts` |

The end-to-end test (`off-chain/src/allowance.integration.test.ts`) runs the
whole protocol on a local devnet and builds each of these attacks as a real
transaction, expecting the scripts to refuse it while it is evaluated: a
second charge in the same period (with honest and with forged state), a
backdated subscription, a junk-token deposit, a close by the merchant, more
than the price in one period, a payout to another address, taking ADA out of
the wallet, and a charge signed by someone who is not the merchant.

Unit tests of the rule live in
`on-chain/lib/allowance/token_period_limit_logic.test.ak`; tests that run the
validator's `publish` and `withdraw` handlers with their parameters applied
live in `on-chain/validators/token_period_limit.ak`.

## Known limits

- **Cost.** Each charge carries the wallet and rule scripts (about 12 KB), so it
  costs the merchant about 0.8 ADA in fees. Subscribing locks about 9 ADA that
  return on cancel (3 in the wallet, 2 per rule as registration deposits) and
  costs about 2 ADA (fee and notice). Reference scripts do not help today: every
  wallet's scripts are parameterised and so unique.
- **Turn-stealing.** Anyone may deposit (zero or more of the token) into a
  wallet; a deposit that lands just before a charge makes that charge fail
  and the collector retry. It costs the attacker a fee each time and steals
  nothing.
- **Front-running a registration.** As with every contracts-library rule,
  someone watching the mempool could register a new wallet's rule credential
  first, making that subscribe transaction fail. It costs them the 2 ADA
  deposit; the subscriber retries with another seed.
- **What the protocol does not cover.** That the merchant delivers the
  service; privacy (everything is public); and the merchant's own Settings (if
  the merchant closes it, it only blocks its own charges).

- The merchant can charge late in one period and early in the next, so two
  charges can be close together in time; each one still belongs to its own
  full period (I1, I2).
- The plan's price and interval are fixed per wallet. Changing them means the
  subscriber updates the wallet's rules (`UpdatePermissions`) or opens a new
  subscription.
