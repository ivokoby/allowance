# Allowance protocol

## Overview

Allowance brings **pull payments with a hard limit** to Cardano, without
custody. Card subscriptions work because the merchant can pull money; wallets
can only push. Here the payer keeps the money in an account only they control
and writes **allowances** on it:

> *"This spender may take up to X of this token per period, and only by
> paying it to this address."*

One account holds many allowances. A subscription is an allowance whose
spender is a merchant. An AI agent's budget is an allowance whose spender is
the agent's key. A team's retainer with a studio is one more row. The owner
adds or removes a row with one signature and can take everything out at any
time.

Two scripts do all of it, deployed **once** and shared by every account:

- **`account`**: the smart wallet. Every account is a UTxO at this one script.
- **`allowances`**: the rule that decides, row by row, who may take what.

Both build on IOG's
[contracts-library](https://github.com/input-output-hk/contracts-library)
(v0.2.0): the account is a fork of its reference smart wallet, and the rule is
a spender script in that wallet's model, whose period arithmetic is a fork of
the library's `lovelace_spending_period_limit`. What each fork changes is
listed under [Validators](#validators).

## Actors

| Actor | What it is on chain | Can |
|-------|---------------------|-----|
| Owner | `owner` of an account: a key, or a script (a multisig, a DAO) | Open the account, add and remove allowances, deposit, withdraw, close. Nobody else can. |
| Spender | Named in one row: a key, or the members of a merchant's Settings | Take tokens within that row's budget, by paying that row's recipient. Nothing else. |
| Merchant admin | The key that governs a merchant's Settings | Replace the merchant's charging keys. Publish the merchant's plans. |
| Collector | A process holding one of a merchant's charging keys | Submit the charges when they are due. It has a spender's power and no more. |
| Anyone | | Add to an account lovelace or a token one of its rows is in. Read everything. |

Cardano scripts never run by themselves: every charge is a transaction that
someone submits. That is the collector's job.

## Assets

- **Account NFT**: one per account, asset name `allowance`, under the
  `account` script's own policy. It proves the UTxO was created through the
  script's creation check, with its rule run on its first state.
- **Payment token**: whatever token a row names. Preprod has no official USD
  stablecoin, so the demo uses **tUSD**, a test token anyone may mint.
- **Lovelace**: an account holds the minimum its UTxO needs (about 2.5 ADA
  with one row, more with more rows). It returns to the owner on close.
- **Settings NFT** (contracts-library): identifies a merchant's Settings UTxO,
  which lists its charging keys.
- **Profile token**: marks a merchant's entry in the directory; only the
  merchant's key can mint it.

## Validators

### `account` (spend and mint, no parameters)

A fork of contracts-library's reference `smart_wallet` (Apache-2.0). It keeps
the library's `WalletDatum` (two maps of delegated scripts, `spenders` and
`depositors`, each with its own state), its redeemers, and its deposit and
withdrawal checks. What changes:

1. **No parameters.** The reference wallet is one script per wallet. This one
   is the same for everyone: it is stored on chain once and every transaction
   refers to it, which is most of why a charge is cheap. An account is a UTxO
   at this script that holds one NFT of this script's policy.
2. **No signature floor and no admin.** A spend is authorized by the account's
   spender scripts alone. The `allowances` rule knows the owner and each row's
   spender, so one account can serve many merchants and agents.
3. **A spend needs at least one spender script**, since without the floor a
   wallet with no rules would be open to anyone.
4. **`UpdatePermissions` is refused.** The rules of an account are fixed when
   it is created, so a merchant can rely on what it verified.
5. **What a spend may move is left to the spender scripts.** The owner can
   then add a subscription and fund it in one transaction.
6. **`Close` is authorized by the spender scripts** and burns the NFT.
7. **One account per transaction.** All accounts share a script and an NFT
   name, and a rule runs once per transaction; with two accounts in it, one
   run could stand for both.

Datum: `WalletDatum { spenders: [allowances ↦ AccountState], depositors: [allowances ↦ 0] }`.

| Redeemer | Accepted when |
|----------|---------------|
| `Spend` | The UTxO holds the NFT, it is the only account in the transaction, every spender script runs, and the account continues in exactly one output at the same address with the NFT, no reference script and the same script lists. |
| `Deposit { out_ix }` | The library's deposit check: the depositor scripts run, the account continues with the same datum and loses nothing. |
| `Close` | Every spender script runs and exactly one NFT is burned. |
| `UpdatePermissions` | Never. |
| Mint `Mint` | Exactly one NFT is minted into the transaction's only output at the script, with an inline datum and no reference script; no account is spent; the new account lists at least one spender script, and every script it lists runs. |
| Mint `Burn` | The library's burn check. |

### `allowances` (withdraw-0 rule, parameter: the `account` script)

A spender and depositor script in the smart wallet's model: the account
requires it to run as a zero-amount withdrawal from its own credential. It is
registered once per network. Its `publish` handler accepts a registration and
nothing else, so it can never be unregistered or delegated.

**State**, kept in the account's datum under the rule's hash:

```
AccountState { owner: Credential, seed: OutputReference, table: [Allowance] }

Allowance {
  label,                    -- a name for the row, at most 32 bytes
  spender,                  -- Key { hash } | Members { settings_policy }
  recipient,                -- the only address the row may pay
  policy_id, asset_name,    -- the token
  max_spend, interval,      -- units per period, period length in ms
  anchor,                   -- start of the first period (POSIX ms)
  period, acc_spend         -- end of the period last charged, and what was taken in it
}
```

`seed` is an output spent by the transaction that opened the account. No two
accounts can share one, so it names the account for good. A table holds at
most 16 rows.

Period *k* of a row is `[anchor + k·interval, anchor + (k+1)·interval)`.
Periods are anchored at the row's own start, not at a calendar grid, so the
n-th charge can never happen before `anchor + (n − 1)·interval`.

**Actions** (the redeemer):

`Open`: an account is created.

- The transaction spends no account and creates exactly one, minting its NFT.
- The account lists this rule, and nothing else, as its spender and as its
  depositor, at an address without a stake credential.
- `seed` is an output this transaction spends.
- The owner authorizes it, so nobody can open an account in someone else's
  name with rows of their own.
- Every row is **fresh**: positive `interval` and `max_spend`, nothing charged
  yet (`period = 0`, `acc_spend = 0`), and a **recent start**: the transaction
  has a finite upper validity bound no later than `anchor + 10 minutes`. The
  ledger only accepts a transaction before that bound, so nobody can be
  granted periods in the past. A future `anchor` (a free trial) is fine.

`Manage`: the owner changes the account.

- The owner authorizes it.
- Either the account ends (no account output, NFT burned), or it continues
  with the same `owner` and `seed` and a table in which every row is one of
  the old rows, unchanged, or a fresh one. Rows are added and removed, never
  edited, so a row's counters only move through `Charge`.
- Funds move freely: they are the owner's.

`Charge { index }`: the spender of row `index` takes tokens.

1. The row's spender authorizes it: the key signs, or enough members of the
   Settings instance sign (the Settings UTxO is a reference input, found by
   its NFT).
2. Both validity bounds are finite, `lower ≥ anchor`, and the whole range lies
   in one period. That period is the one being charged.
3. `period ≥ row.period`: no charging a past period.
4. The account loses a positive amount of the row's token **and nothing else
   changes in its value**: no lovelace and no other token leaves or enters.
5. `acc = row.acc_spend + amount` if the period is the stored one, else
   `amount`; `acc ≤ max_spend`. A missed period is gone: the limit never adds
   up.
6. At least `amount` reaches the row's `recipient`, in outputs whose inline
   datum is the `Receipt { account: seed, label, period }` of this charge.
7. The new datum is the old one with only this row's `period` and `acc_spend`
   updated. No other row, the owner, the seed or the script lists can change.

A charge may take **part** of the budget: several charges fit in one period as
long as their sum stays within `max_spend`. That is metered billing (an API
that bills per request) with a cap the payer set.

`TopUp`: anyone adds funds.

- The account continues at the same address with the same datum and no
  reference script, loses nothing, and gains only lovelace or a token one of
  its rows is in. Tokens the account has no use for cannot be pushed into it.

### Settings (contracts-library, unchanged)

A merchant's charging keys live in a Settings instance: a UTxO, found by its
NFT, that lists `members` and a `threshold`. A subscription names the Settings
policy, not a key, so the merchant replaces its keys (two transactions by its
admin key: propose, then apply) and no subscriber signs anything. From the
second transaction on, the old keys cannot charge.

## Transactions

Built by the off-chain SDK (`off-chain/src/allowance/transactions.ts`). Each
is returned unsigned; a browser wallet (CIP-30) or a mnemonic signs it. Times
come from the chain, not the local clock.

**Once per network**

1. *Store the scripts*: two transactions put `account` and `allowances` in
   outputs at an address nobody can spend from (a native script that can
   never be satisfied), to be used as reference scripts.
2. *Register the rule*: registers the `allowances` credential, so its
   withdrawals can run.

**Merchant**

3. *Open a shop*: one transaction launches the merchant's Settings and
   publishes its plans in the directory.
4. *Publish plans*: a newer profile replaces the older one for readers.
5. *Replace the charging keys*: propose, then apply.
6. *Charge*: spends the account with `Spend`, runs the rule with
   `Charge { index }`, pays the recipient in an output tagged with the
   receipt, and continues the account with the row's counters updated. The
   charging key signs and pays the fee. The validity range is short and always
   ends before the period does.
7. *Gather the payments*: each payment arrives as its own output with its
   receipt; this spends them into plain funds.

**Owner**

8. *Subscribe*: with no account yet, opens one with the deposit and the first
   row (`Open`). With an account, adds the row and the deposit (`Manage`).
   Either way it is one transaction and one signature.
9. *Give an agent a budget*: `Manage` adding a row whose spender is the
   agent's key and whose recipient is the provider it may pay.
10. *Cancel / revoke*: `Manage` removing the row.
11. *Add funds*: `Manage` by the owner, or `TopUp` by anyone.
12. *Withdraw*: `Manage` taking tokens out.
13. *Close*: `Manage` with no account output; the NFT is burned and every
    asset returns to the owner.

### Finding accounts

Every account lives at one address. One query of that address returns them
all, and each datum says who owns it and what each row allows. An owner finds
their account from their key; a merchant finds its subscribers by looking for
rows that name its Settings and its payout address with a plan's terms. There
is nothing else to index and no off-chain registry.

Readers do not trust a UTxO because it sits at the address: they require the
account NFT (which only the creation check can mint) and decode the datum
strictly.

### Receipts

Every payment is an output at the recipient's address whose datum names the
account, the row and the period it pays for. A merchant reconciles its income
from its own address alone: which subscriber paid, for which plan, for which
period, in which transaction. The web app exports this as CSV.

### Finding merchants: the directory

A merchant publishes its plans so any app can list it, with no configuration
file and no server. A **profile** is a UTxO at the directory address with the
inline datum

`Profile = Constr 0 [version (1), name, key_hash, payout_address, settings_seed_tx,
settings_seed_index, token_policy, token_name, [Constr 0 [plan_id, title,
description, price, interval, suggested_periods]], published_at]`

and one **profile token**, minted under the native policy `sig(key_hash)`.

- The directory address belongs to a native script that can never be
  satisfied, so nobody can move or delete a profile.
- Only the merchant's key can mint its profile token, so a profile that holds
  it was published by that key. Readers also require the payout address to
  belong to the same key.
- A merchant updates its plans by publishing a newer profile; readers take the
  one with the highest `published_at` per key. Existing subscriptions are
  unaffected: each row carries its own terms.

The directory is a convenience for discovery. It grants nothing: what a
merchant may take is decided only by the rows each owner wrote.

### Collector

`just collector` reads the account address every 20 s and submits the charges
that are due, one at a time, waiting for each to confirm. It serves every
merchant in the directory whose Settings lists its key, so one collector can
work for many merchants: a merchant opts in by adding the key and out by
removing it.

## Invariants

- **I1 · Budget.** For every row and every period, the tokens that leave the
  account under that row total at most `max_spend`.
- **I2 · Nothing earlier than agreed.** Before `anchor + (n − 1)·interval`, at
  most `(n − 1)·max_spend` has left under a row.
- **I3 · Only the token.** A charge cannot change the account's lovelace or
  any other asset.
- **I4 · Only to the recipient.** What a charge takes reaches the row's
  recipient, with a receipt.
- **I5 · Rows are independent.** Charging one row cannot change, reset, add or
  remove another, nor the owner, nor the rules.
- **I6 · Exit.** The owner can always remove a row, withdraw, or close and
  recover every asset. No spender can prevent it.
- **I7 · No catch-up.** Missed periods do not accumulate.
- **I8 · Fixed rules.** An account's scripts never change after it is opened.

## Threats and how they are handled

| Attack | Handled by | Test |
|--------|------------|------|
| Charge more than the limit, or twice in a period | I1, charge step 5 | `over_cap_in_one_charge_rejected`, `second_charge_in_same_period_rejected` |
| Collect several missed periods at once | I7, step 5 | `missed_periods_cannot_be_collected_at_once` |
| A validity range across a period end, unbounded, or backdated | steps 2–3 | `validity_range_crossing_period_end_rejected`, `unbounded_validity_range_rejected`, `backdated_charge_rejected` |
| Charge before the row starts | step 2 | `charge_before_anchor_rejected` |
| Double charge around a calendar boundary | anchored periods | `grid_boundary_does_not_reset_the_budget` |
| Backdate a row to charge twice in a row | fresh rows: recent start | `open_with_a_backdated_row_rejected`, `owner_cannot_add_a_backdated_row`, `anchor_recent_*` |
| Take ADA or another token with the payment | I3, step 4 | `lovelace_outflow_rejected`, `other_token_outflow_rejected` |
| Pay someone other than the recipient | I4, step 6 | `payment_to_another_address_rejected`, `payment_short_of_the_outflow_rejected` |
| Reuse a receipt of another account or period | step 6 | `payment_with_another_accounts_receipt_rejected`, `payment_with_another_periods_receipt_rejected` |
| Lie about the counters, or drop the table | step 7 | `understated_spend_in_new_state_rejected`, `wrong_period_in_new_state_rejected`, `missing_table_in_output_rejected` |
| Raise the budget or change the recipient while charging | step 7 | `raising_the_budget_while_charging_rejected`, `changing_the_recipient_while_charging_rejected` |
| A spender touching another row | I5 | `spender_cannot_use_another_rows_budget`, `spender_cannot_reset_another_row`, `spender_cannot_remove_another_row`, `spender_cannot_add_a_row` |
| Charge with a key that is not the spender's (the owner's included) | step 1 | `charge_without_the_spender_signature_rejected`, `charge_signed_by_the_owner_alone_rejected` |
| A charging key the merchant replaced | Settings read on every charge | `rotated_out_key_may_not_charge`, `rotated_in_key_may_charge` |
| A spender managing, emptying or closing the account | `Manage` needs the owner | `spender_cannot_manage`, `spender_cannot_close_the_account`, `charge_that_closes_the_account_rejected` |
| Take the account over | `owner` and `seed` never change | `owner_cannot_hand_the_account_over`, `charge_that_changes_the_owner_rejected` |
| Open an account in someone's name with hostile rows | `Open` needs the owner | `open_without_the_owner_rejected` |
| Fill the account with junk tokens until no charge fits | `TopUp` takes only useful tokens | `top_up_with_a_junk_token_rejected`, `charge_that_adds_a_junk_token_rejected` |
| "Deposit" while rewriting the table or taking funds | `TopUp` keeps the datum, loses nothing | `top_up_that_resets_a_row_rejected`, `top_up_that_takes_tokens_rejected` |
| Spend two accounts in one transaction so one run of the rule covers both | one account per transaction | `two_accounts_in_one_transaction_rejected` |
| Swap, add or drop the account's rules | I8 | `spend_that_swaps_the_rule_rejected`, `update_permissions_refused` |
| Spend an account without running the rule | account validator | `spend_without_the_rule_rejected`, `spend_signed_by_the_owner_without_the_rule_rejected` |
| A fake account (a UTxO at the address without the NFT) | NFT required; readers check it | `spend_of_a_utxo_without_the_nft_rejected` |
| Impersonate a merchant in the directory | profile token only the merchant's key mints | `directory.test.ts` |

The end-to-end test (`off-chain/src/allowance.integration.test.ts`) runs the
whole protocol on a local devnet: setup, a merchant whose admin key, charging
key and payout address are three different wallets, one subscriber with one
account holding a subscription and an agent's budget, a key rotation, top-ups,
cancel, withdraw and close. Along the way it builds each attack above that can
be tried with a transaction exactly as an attacker would, and expects the
scripts to refuse it while it is evaluated.

On-chain tests: `on-chain/lib/allowance/table.test.ak` (the rule),
`on-chain/validators/allowances.ak` and `on-chain/validators/account.ak` (the
handlers, called the way the ledger calls them).

## Costs, measured on preprod

| Transaction | Network fee | ADA set aside |
|-------------|-------------|---------------|
| Charge | 0.41 to 0.44 ADA, paid by whoever charges | about 1.2 ADA travels with the payment (the minimum an output must hold); it lands at the merchant's own address |
| Subscribe (opens the account) | about 0.37 ADA | about 2.5 ADA in the account, back on close |
| Add an allowance to an account | about 0.39 ADA | a little more ADA in the account per row |
| Cancel, add funds, withdraw, close | 0.35 to 0.42 ADA | none |
| Gather received payments | about 0.17 ADA | none; it frees the ADA that travelled with them |
| Replace the charging keys | about 0.31 ADA each of the two steps | none |

The end-to-end test prints these for a local devnet on every run. The scripts
are referenced, not carried: a charge is small whatever the number of accounts
(the same account opened with its scripts attached costs 0.62 ADA instead of
0.37). Opening an account registers nothing, so it locks no stake
deposits.

## Known limits

- **A charge has a fixed cost.** About 0.42 ADA whatever the amount, so very
  small payments are better billed together: a metered row can be charged
  once per period, or when what is owed justifies the fee.
- **The protocol takes no fee on chain.** See the README for how the project
  expects to pay for itself.
- **Turn-stealing.** Anyone may add funds to an account; a deposit that lands
  just before a charge makes that charge fail and the collector retry. It
  costs the attacker a fee each time and takes nothing.
- **One account per transaction** means a collector charges accounts one by
  one. Many rows of one account are also charged one per transaction.
- **A table holds at most 16 rows**, so that a charge stays affordable.
- **Two charges can be close in time**: late in one period and early in the
  next. Each still belongs to its own full period (I1, I2).
- **Reading needs an indexer.** The SDK works with any MeshJS provider (Koios,
  Blockfrost, a node of your own). The web app keeps the last state it read
  and its hosted proxy serves the last good answer when the indexer fails, so
  an outage makes the app read-only instead of blank; it cannot make it
  submit.
- **What the protocol does not cover.** That the merchant delivers the
  service; privacy (everything is public); the merchant's own Settings (a
  merchant that closes it only blocks its own charges); and the payer's
  choice of spender (a `Members` row trusts whichever Settings policy the
  owner wrote, within that row's budget and recipient).
- **Pre-release dependencies.** contracts-library v0.2.0 is not audited, and
  neither is this code.
