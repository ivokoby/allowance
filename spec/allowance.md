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
- **`full_recipient_allow_list`** (contracts-library): payouts may only go to
  the merchant's address (and, later, the protocol fee address).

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

**`publish`**: registering the stake credential requires valid parameters
(`interval > 0`, `max_spend ≥ 0`, `anchor ≥ 0`) and the initial state
`{ period: 0, acc_spend: 0 }` in the new wallet datum. Unregistering is only
accepted when the script leaves the wallet (contracts-library's
`reference_publish`).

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
Settings protocol that holds each merchant's `WalletConfig`, and
`full_recipient_allow_list`. See the contracts-library specification.

## Transactions

1. **Merchant onboarding**: launch a Settings instance whose `WalletConfig` is
   `{ members: [merchant key hash], threshold: 1 }`. Publish the plan
   (token, price, interval, payout address) off-chain.
2. **Subscribe** (signed by the subscriber): mint the wallet NFT with
   `spenders = [token_period_limit ↦ {0, 0}, full_recipient_allow_list ↦ 0]`,
   registering both scripts (their `publish` handlers run), then deposit the
   payment token (for example three periods' worth).
3. **Charge** (signed by the merchant, fee paid by the merchant): spend the
   wallet UTxO, pay `≤ max_spend − acc` tokens to the merchant, continue the
   wallet with the new state, invoke both spender scripts, and set the validity
   range inside the current period.
4. **Top up**: `Deposit` more tokens; anyone can.
5. **Cancel** (signed by the subscriber): `Close` burns the NFT, unregisters
   both scripts (refunding their deposits) and sends everything to the
   subscriber.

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
| Double charge around a calendar boundary | anchored periods | `grid_boundary_does_not_reset_the_budget` |
| Take ADA or other tokens | I3, rule step 6 | `lovelace_outflow_rejected`, `other_token_outflow_rejected` |
| Forge or drop the state | rule step 7 | `understated_spend_in_new_state_rejected`, `wrong_period_in_new_state_rejected`, `missing_state_in_output_rejected` |
| Hide funds in a decoy output at the wallet address | NFT-bearing outputs only | `decoy_output_without_nft_counts_as_outflow` |
| Pay someone else | I4, `full_recipient_allow_list` | library tests; end-to-end tests |
| Merchant Settings with an invalid threshold | charges fail (funds stay safe) | documented, not a loss of funds |

Unit tests live in `on-chain/lib/allowance/token_period_limit_logic.test.ak`.

## Known limits

- The merchant can charge late in one period and early in the next, so two
  charges can be close together in time; each one still belongs to its own
  full period (I1, I2).
- The plan's price and interval are fixed per wallet. Changing them means the
  subscriber updates the wallet's rules (`UpdatePermissions`) or opens a new
  subscription.
