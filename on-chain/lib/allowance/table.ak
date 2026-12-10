//// The allowance table: the state and the rules of the `allowances` smart
//// wallet spender (withdraw-0) script.
////
//// One account holds one table. Each row, an `Allowance`, lets one spender
//// take at most `max_spend` of one token per `interval`, and only by paying
//// it to one `recipient`. A subscription is a row whose spender is a
//// merchant; an AI agent's budget is a row whose spender is the agent's key.
////
//// The script is shared: one deployment serves every account. An account's
//// state (its owner, its identity and its table) lives in the account's own
//// datum, in the `spenders` map of the smart wallet, under this script's hash.
////
//// Four things can happen to an account:
////
//// - `Open`: the account is created. Its owner authorizes it and every row
////   starts clean.
//// - `Manage`: the owner rewrites the table (adds or removes rows), moves
////   funds in or out, or closes the account. A new row must start now or
////   later, with a clean state.
//// - `Charge { index }`: the row's spender moves tokens out, within the row's
////   budget, to the row's recipient. Everything else stays exactly as it is.
//// - `TopUp`: anyone adds funds. Nothing leaves and nothing else changes.
////
//// The period arithmetic is a fork of `lovelace_spending_period_limit_logic`
//// from input-output-hk/contracts-library v0.2.0 (Apache-2.0). What changes:
////
//// 1. It counts a chosen token instead of lovelace, and the account must
////    change by exactly the amount charged: nothing else leaves or enters.
//// 2. Periods are anchored at the row's `anchor` (its start, POSIX ms), not at
////    multiples of `interval` counted from 1970. With a fixed grid, someone
////    who subscribes one day before a grid boundary can be charged twice in
////    two days. With an anchor, the n-th charge can never happen before
////    `anchor + (n - 1) * interval`.
//// 3. It rejects spends whose validity starts before `anchor`.
//// 4. A new row's `anchor` must be recent: the transaction that adds it must
////    expire at most `max_anchor_lag` ms after `anchor`, so nobody can be
////    granted periods in the past. A future `anchor` (a free trial) is fine.
//// 5. The state is a list of rows instead of one counter, the spender must
////    authorize the spend, and the payment must reach the row's recipient in
////    an output tagged with a `Receipt`.
//// 6. The script is not pinned to one wallet by its parameters, so it is
////    deployed once and used as a reference script by every account. It
////    accepts exactly one account per transaction.

use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/interval.{Finite, Interval}
use aiken/primitive/bytearray
use cardano/address.{Address, Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{InlineDatum, Output, OutputReference, Transaction}
use contracts_library/authorization
use contracts_library/smart_wallet/checks.{signed_m_of_n}
use contracts_library/smart_wallet/types.{WalletDatum}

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

/// The state of one account: what this script keeps under its own hash in the
/// account datum's `spenders` map.
pub type AccountState {
  /// Who manages the account: a key, or a script (a multisig, a DAO).
  owner: Credential,
  /// An output spent by the transaction that opened the account. No two
  /// accounts share one, so it names the account.
  seed: OutputReference,
  table: List<Allowance>,
}

/// What a transaction does to the account (the withdraw redeemer).
pub type Action {
  Open
  Manage
  Charge { index: Int }
  TopUp
}

/// The inline datum of the output that pays a charge. It names the account
/// (by its `seed`), the row and the period, so a merchant can reconcile each
/// payment.
pub type Receipt {
  account: OutputReference,
  label: ByteArray,
  period: Int,
}

/// Asset name of the NFT every account UTxO carries, under the account
/// script's own policy.
pub const wallet_token_name = "allowance"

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

/// The account UTxO a transaction spends: its only input at `wallet`.
///
/// > [!NOTE]
/// > One account per transaction. The account validator requires the same,
/// > so a single run of this script can never stand for two accounts.
fn account_input(self: Transaction, wallet: Credential) -> Output {
  expect [input] = list.filter(
    self.inputs,
    fn(input) { input.output.address.payment_credential == wallet },
  )
  input.output
}

/// The outputs a transaction creates at `wallet`.
fn account_outputs(self: Transaction, wallet: Credential) -> List<Output> {
  list.filter(
    self.outputs,
    fn(output) { output.address.payment_credential == wallet },
  )
}

fn wallet_datum(output: Output) -> WalletDatum {
  expect InlineDatum(raw) = output.datum
  expect datum: WalletDatum = raw
  datum
}

/// This script's own state in an account datum.
fn own_state(datum: WalletDatum, own_hash: ScriptHash) -> AccountState {
  expect Some(data) = pairs.get_first(datum.spenders, own_hash)
  expect state: AccountState = data
  state
}

/// Validate the creation of an account.
///
/// - The transaction spends no account and creates exactly one, minting its
///   NFT (the account validator checks where the NFT goes).
/// - The new account lists this script, and nothing else, as its spender and
///   as its depositor, at an address without a stake credential.
/// - Its `seed` is an output this transaction spends, so no other account can
///   ever carry the same one.
/// - Its owner authorizes the creation: nobody can open an account in someone
///   else's name with rows of their own.
/// - Every row is fresh (`table_valid`).
pub fn validate_open(
  self: Transaction,
  wallet: Credential,
  own_hash: ScriptHash,
) -> Bool {
  expect Script(wallet_hash) = wallet
  expect [] = list.filter(
    self.inputs,
    fn(input) { input.output.address.payment_credential == wallet },
  )
  expect [output] = account_outputs(self, wallet)
  let datum = wallet_datum(output)
  expect [Pair(spender, data)] = datum.spenders
  expect [Pair(depositor, marker)] = datum.depositors
  expect state: AccountState = data
  let stateless: Data = 0
  and {
    spender == own_hash,
    depositor == own_hash,
    marker == stateless,
    assets.quantity_of(self.mint, wallet_hash, wallet_token_name) == 1,
    output.address.stake_credential == None,
    list.any(self.inputs, fn(input) { input.output_reference == state.seed }),
    authorization.is_authorized(
      state.owner,
      self.extra_signatories,
      self.withdrawals,
    ),
    table_valid([], state.table, self.validity_range),
  }
}

/// Validate a spend of the account that charges row `index`.
///
/// - The row's spender authorizes it.
/// - Both validity bounds are finite, start at or after the row's `anchor`,
///   and fall in the same period. That period is the one being charged.
/// - The account loses a positive amount of the row's token and nothing else
///   changes in its value: no other asset leaves or enters, lovelace included.
/// - The amount is added to the stored one when the period is the stored one,
///   or starts from zero when it is a later one. Earlier periods are rejected.
///   The total must stay within `max_spend`.
/// - At least that amount reaches the row's `recipient`, in outputs that carry
///   the `Receipt` of this account, row and period as their inline datum.
/// - The new datum is the old one with only this row's `period` and
///   `acc_spend` updated.
pub fn validate_charge(
  self: Transaction,
  wallet: Credential,
  own_hash: ScriptHash,
  index: Int,
) -> Bool {
  let input = account_input(self, wallet)
  expect [output] = account_outputs(self, wallet)
  let datum = wallet_datum(input)
  let state = own_state(datum, own_hash)
  expect Some(row) = list.at(state.table, index)
  expect Finite(lower) = self.validity_range.lower_bound.bound_type
  expect Finite(upper) = self.validity_range.upper_bound.bound_type

  let outflow = assets.merge(input.value, assets.negate(output.value))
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
  let next: Data = AccountState {
    ..state,
    table: replace_at(
      state.table,
      index,
      Allowance { ..row, period, acc_spend },
    ),
  }
  let expected: Data = WalletDatum { ..datum, spenders: [Pair(own_hash, next)] }
  let receipt: Data = Receipt { account: state.seed, label: row.label, period }
  and {
    spender_authorized(row.spender, self),
    lower >= row.anchor,
    same_period,
    period >= row.period,
    tx_spend > 0,
    acc_spend <= row.max_spend,
    assets.flatten(outflow) == [(row.policy_id, row.asset_name, tx_spend)],
    paid_to(self.outputs, row.recipient, receipt, row.policy_id, row.asset_name) >= tx_spend,
    output.datum == InlineDatum(expected),
  }
}

/// Validate a spend of the account made by its owner. The owner authorizes
/// it, and either the account is closed (no account output, its NFT burned),
/// or it continues with the same owner and identity and a table the owner may
/// write (`table_valid`). Funds may move freely: they are the owner's.
pub fn validate_manage(
  self: Transaction,
  wallet: Credential,
  own_hash: ScriptHash,
) -> Bool {
  expect Script(wallet_hash) = wallet
  let input = account_input(self, wallet)
  let state = own_state(wallet_datum(input), own_hash)
  let by_owner = authorization.is_authorized(
    state.owner,
    self.extra_signatories,
    self.withdrawals,
  )
  when account_outputs(self, wallet) is {
    [] ->
      by_owner && assets.quantity_of(self.mint, wallet_hash, wallet_token_name) == -1
    [output] -> {
      let next = own_state(wallet_datum(output), own_hash)
      and {
        by_owner,
        next.owner == state.owner,
        next.seed == state.seed,
        table_valid(state.table, next.table, self.validity_range),
      }
    }
    _ -> False
  }
}

/// Validate a deposit by anyone: the account continues at the same address
/// with the same datum, loses nothing, and gains only lovelace or a token one
/// of its rows is denominated in. Tokens the account has no use for cannot be
/// pushed into it.
pub fn validate_top_up(
  self: Transaction,
  wallet: Credential,
  own_hash: ScriptHash,
) -> Bool {
  let input = account_input(self, wallet)
  expect [output] = account_outputs(self, wallet)
  let state = own_state(wallet_datum(input), own_hash)
  let gained = assets.merge(output.value, assets.negate(input.value))
  and {
    output.datum == input.datum,
    output.address == input.address,
    output.reference_script == None,
    list.all(
      assets.flatten(gained),
      fn(entry) {
        let (policy_id, asset_name, quantity) = entry
        quantity > 0 && or {
          policy_id == assets.ada_policy_id,
          list.any(
            state.table,
            fn(row) {
              row.policy_id == policy_id && row.asset_name == asset_name
            },
          ),
        }
      },
    ),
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
