//// The allowance table: the state and the rules of the `allowances` smart
//// wallet spender (withdraw-0) script.
////
//// One account holds one table. Each row, an `Allowance`, lets one spender
//// take at most `max_spend` of one token per `interval`, and only by paying
//// it to one `recipient`. A subscription is a row whose spender is a
//// merchant; an AI agent's budget is a row whose spender is the agent's key.
////
//// Two things can happen to the table:
////
//// - `Charge { index }`: the row's spender moves tokens out, within the row's
////   budget, to the row's recipient. Every other row stays exactly as it is.
//// - `Manage`: the account's owner rewrites the table (adds or removes rows)
////   or takes funds out. A new row must start now or later, with a clean
////   state.
////
//// The period arithmetic is a fork of `lovelace_spending_period_limit_logic`
//// from input-output-hk/contracts-library v0.2.0 (Apache-2.0). What changes:
////
//// 1. It counts a chosen token instead of lovelace, and forbids any net
////    outflow of every other asset, lovelace included.
//// 2. Periods are anchored at the row's `anchor` (its start, POSIX ms), not at
////    multiples of `interval` counted from 1970. With a fixed grid, someone
////    who subscribes one day before a grid boundary can be charged twice in
////    two days. With an anchor, the n-th charge can never happen before
////    `anchor + (n - 1) * interval`.
//// 3. It rejects spends whose validity starts before `anchor`, and spends
////    that move the token into the wallet.
//// 4. A new row's `anchor` must be recent: the transaction that adds it must
////    expire at most `max_anchor_lag` ms after `anchor`, so nobody can be
////    granted periods in the past. A future `anchor` (a free trial) is fine.
//// 5. The state is a list of rows instead of one counter, the spender must
////    authorize the spend, and the payment must reach the row's recipient in
////    an output tagged with a `Receipt`.

use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/interval.{Finite, Interval}
use aiken/primitive/bytearray
use cardano/address.{Address, Credential, Script}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{InlineDatum, Output, Transaction}
use contracts_library/authorization
use contracts_library/smart_wallet/checks.{signed_m_of_n, sum_at_credential}
use contracts_library/smart_wallet/withdrawal

/// Who may charge a row.
pub type Spender {
  /// One key: an AI agent, or a merchant that signs with a single key.
  Key { hash: VerificationKeyHash }
  /// The members of a contracts-library Settings instance, identified by the
  /// policy of its NFT: at least `threshold` of its `members` must sign. A
  /// merchant changes its charging keys there without touching any account.
  Members { settings_policy: PolicyId }
}

/// One row of the table.
pub type Allowance {
  /// A name for the row, chosen when it is added (a plan id, an agent's
  /// name). At most `max_label_length` bytes. It is copied into the receipt.
  label: ByteArray,
  spender: Spender,
  /// The only address the row's payments may go to.
  recipient: Address,
  policy_id: PolicyId,
  asset_name: AssetName,
  /// Token units the spender may take per period.
  max_spend: Int,
  /// Period length in ms.
  interval: Int,
  /// Start of the first period (POSIX ms).
  anchor: Int,
  /// End (POSIX ms, exclusive) of the period that was last charged; `0` means
  /// nothing has been charged yet.
  period: Int,
  /// Token units paid out so far in that period.
  acc_spend: Int,
}

/// What a spend of the account does to the table (the withdraw redeemer).
pub type Action {
  Manage
  Charge { index: Int }
}

/// The inline datum of the output that pays a charge. It names the account,
/// the row and the period, so a merchant can reconcile each payment, and one
/// output can never count as the payment of two accounts.
pub type Receipt {
  wallet: ScriptHash,
  label: ByteArray,
  period: Int,
}

/// Asset name of a Settings NFT (contracts-library): "settings".
pub const settings_token_name = "settings"

/// How far a new row's `anchor` may lie in the past, in ms (10 minutes).
/// Enough to build, sign and submit the transaction that adds it.
pub const max_anchor_lag = 600_000

/// Most rows a table may hold. Every charge reads the whole table, so the cap
/// keeps a charge affordable whatever the owner adds.
pub const max_allowances = 16

pub const max_label_length = 32

/// The start of a row is recent: the transaction has a finite upper validity
/// bound no later than `anchor + max_anchor_lag`. The ledger only accepts a
/// transaction before its upper bound, so when the row is added `anchor` is at
/// most `max_anchor_lag` ms in the past.
pub fn anchor_recent(validity_range: Interval, anchor: Int) -> Bool {
  when validity_range.upper_bound.bound_type is {
    Finite(upper) -> upper <= anchor + max_anchor_lag
    _ -> False
  }
}

/// A row as it must be when it is added: usable numbers, nothing charged yet,
/// and a recent or future start.
pub fn allowance_fresh(row: Allowance, validity_range: Interval) -> Bool {
  and {
    row.interval > 0,
    row.max_spend > 0,
    row.anchor >= 0,
    row.period == 0,
    row.acc_spend == 0,
    bytearray.length(row.label) <= max_label_length,
    anchor_recent(validity_range, row.anchor),
  }
}

/// A table the owner may write over `old`: every row is either one of the old
/// rows, unchanged, or a fresh one. Rows can be added and removed, never
/// edited, so the state of a row only moves through `Charge`.
pub fn table_valid(
  old: List<Allowance>,
  new: List<Allowance>,
  validity_range: Interval,
) -> Bool {
  list.length(new) <= max_allowances && list.all(
    new,
    fn(row) { list.has(old, row) || allowance_fresh(row, validity_range) },
  )
}

/// The table a new account may start with (checked when the script is
/// registered): only fresh rows.
pub fn initial_table_valid(data: Data, validity_range: Interval) -> Bool {
  expect table: List<Allowance> = data
  table_valid([], table, validity_range)
}

/// End (exclusive) of the `[start, end)` period that contains `time`, where
/// periods are `interval` ms long and the first one starts at `anchor`.
/// Only meaningful for `time >= anchor`.
pub fn period_end(time: Int, anchor: Int, interval: Int) -> Int {
  anchor + ( ( time - anchor ) / interval + 1 ) * interval
}

/// The row's spender approves the transaction.
///
/// > [!NOTE]
/// > `Members` reads the Settings UTxO from the reference inputs, located by
/// > its NFT. The policy comes from the row, which the account's owner wrote:
/// > the owner decides whose Settings to trust. A policy that is not a
/// > genuine Settings instance only empowers whoever the owner named, and the
/// > budget and the recipient of the row bind them all the same.
pub fn spender_authorized(spender: Spender, self: Transaction) -> Bool {
  when spender is {
    Key { hash } -> list.has(self.extra_signatories, hash)
    Members { settings_policy } ->
      signed_m_of_n(self, settings_policy, settings_token_name)
  }
}

/// Validate a `Spend` of the account that charges row `index`.
///
/// - The row's spender authorizes it.
/// - Both validity bounds are finite, start at or after the row's `anchor`,
///   and fall in the same period. That period is the one being charged.
/// - The token outflow is positive. It is added to the stored amount when the
///   period is the stored one, or starts from zero when it is a later one.
///   Earlier periods are rejected. The total must stay within `max_spend`.
/// - No other asset (lovelace included) may leave the account.
/// - At least the outflow reaches the row's `recipient`, in outputs that carry
///   the `Receipt` of this account, row and period as their inline datum.
/// - The new table is the old one with only this row's `period` and
///   `acc_spend` updated.
///
/// > [!WARNING]
/// > `wallet` must be a `Script` credential, and the transaction must carry an
/// > NFT-bearing wallet input and output whose `spenders` map lists `own_hash`
/// > with a table; otherwise the transaction fails.
pub fn validate_charge(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  own_hash: ScriptHash,
  index: Int,
) -> Bool {
  expect Script(wallet_hash) = wallet
  expect current: List<Allowance> = withdrawal.own_withdrawal_data_in(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  let next = withdrawal.own_withdrawal_data(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  expect Some(row) = list.at(current, index)
  expect Finite(lower) = self.validity_range.lower_bound.bound_type
  expect Finite(upper) = self.validity_range.upper_bound.bound_type

  let outflow = net_outflow(self, wallet, wallet_token_name)
  let tx_spend = assets.quantity_of(outflow, row.policy_id, row.asset_name)
  let period = period_end(lower, row.anchor, row.interval)
  let same_period = if self.validity_range.upper_bound.is_inclusive {
    upper < period
  } else {
    upper <= period
  }
  let acc_spend = if row.period == period {
    row.acc_spend + tx_spend
  } else {
    tx_spend
  }
  let expected: Data = replace_at(
    current,
    index,
    Allowance { ..row, period, acc_spend },
  )
  let receipt: Data = Receipt { wallet: wallet_hash, label: row.label, period }
  and {
    spender_authorized(row.spender, self),
    lower >= row.anchor,
    same_period,
    period >= row.period,
    tx_spend > 0,
    acc_spend <= row.max_spend,
    only_token_leaves(outflow, row.policy_id, row.asset_name),
    paid_to(self.outputs, row.recipient, receipt, row.policy_id, row.asset_name) >= tx_spend,
    next == expected,
  }
}

/// Validate a `Spend` of the account made by its owner: the owner authorizes
/// it and the new table is one the owner may write (`table_valid`). Funds may
/// leave freely: they are the owner's.
pub fn validate_manage(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  own_hash: ScriptHash,
  owner: Credential,
) -> Bool {
  expect current: List<Allowance> = withdrawal.own_withdrawal_data_in(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  expect next: List<Allowance> = withdrawal.own_withdrawal_data(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  and {
    authorization.is_authorized(owner, self.extra_signatories, self.withdrawals),
    table_valid(current, next, self.validity_range),
  }
}

/// `rows` with the row at `index` replaced by `row`.
fn replace_at(
  rows: List<Allowance>,
  index: Int,
  row: Allowance,
) -> List<Allowance> {
  when rows is {
    [] -> []
    [head, ..tail] ->
      if index == 0 {
        [row, ..tail]
      } else {
        [head, ..replace_at(tail, index - 1, row)]
      }
  }
}

/// Net outflow at the wallet: summed input value minus summed output value
/// over the NFT-bearing UTxOs at `wallet`. Outputs at the wallet address
/// without the NFT are not wallet funds, so value sent there counts as
/// outflow.
fn net_outflow(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
) -> Assets {
  let input = sum_at_credential(
    list.map(self.inputs, fn(input) { input.output }),
    wallet,
    wallet_token_name,
  )
  let output = sum_at_credential(self.outputs, wallet, wallet_token_name)
  assets.merge(input, assets.negate(output))
}

/// Every asset other than the row's token has a net outflow of zero or less.
fn only_token_leaves(
  outflow: Assets,
  policy_id: PolicyId,
  asset_name: AssetName,
) -> Bool {
  list.all(
    assets.flatten(outflow),
    fn(entry) {
      let (p, n, q) = entry
      q <= 0 || p == policy_id && n == asset_name
    },
  )
}

/// Units of the token in the outputs at `recipient` that carry `receipt` as
/// their inline datum.
fn paid_to(
  outputs: List<Output>,
  recipient: Address,
  receipt: Data,
  policy_id: PolicyId,
  asset_name: AssetName,
) -> Int {
  list.foldl(
    outputs,
    0,
    fn(output, total) {
      if output.address == recipient && output.datum == InlineDatum(receipt) {
        total + assets.quantity_of(output.value, policy_id, asset_name)
      } else {
        total
      }
    },
  )
}
