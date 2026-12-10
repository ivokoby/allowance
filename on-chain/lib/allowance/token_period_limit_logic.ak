//// `token_period_limit`: a smart wallet spender (withdraw-0) script that caps
//// how much of ONE token the wallet may pay out per period, with periods that
//// start on the day the subscription starts.
////
//// This module is a fork of `lovelace_spending_period_limit_logic` from
//// input-output-hk/contracts-library v0.2.0 (Apache-2.0). What changes:
////
//// 1. It counts a chosen token `(policy_id, asset_name)` instead of lovelace,
////    so a subscription can be priced in a stablecoin.
//// 2. It forbids any net outflow of every other asset, lovelace included, so
////    the spender cannot take ADA or other tokens from the wallet.
//// 3. Periods are anchored at `anchor` (the subscription start, POSIX ms), not
////    at multiples of `interval` counted from 1970. With a fixed grid, someone
////    who subscribes one day before a grid boundary can be charged twice in two
////    days. With an anchor, the n-th charge can never happen before
////    `anchor + (n - 1) * interval`.
//// 4. It rejects spends whose validity starts before `anchor`, and spends that
////    move the token into the wallet (negative outflow).
//// 5. On registration it requires `anchor` to be recent: the registering
////    transaction must expire at most `max_anchor_lag` ms after `anchor`. A
////    dishonest front end therefore cannot backdate a subscription to allow
////    two charges in a row. A future `anchor` (a free trial) is allowed.
////
//// Like the original, it keeps mutable state `{ period, acc_spend }` in the
//// wallet datum's `spenders` map and checks the input -> output transition.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite, Interval}
use cardano/address.{Credential}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/checks.{sum_at_credential}
use contracts_library/smart_wallet/withdrawal

/// Mutable state. `period` is the end (POSIX ms, exclusive) of the period
/// that was last charged; `0` means nothing has been charged yet. `acc_spend`
/// is the amount of the token paid out so far in that period.
pub type TokenPeriodState {
  period: Int,
  acc_spend: Int,
}

/// The state a wallet must store when it adds this script: no period started
/// and nothing spent.
pub fn initial_state_valid(data: Data) -> Bool {
  expect state: TokenPeriodState = data
  and {
    state.period == 0,
    state.acc_spend == 0,
  }
}

/// Usable parameters: a positive period length, a non-negative budget and a
/// non-negative anchor.
pub fn params_valid(interval: Int, max_spend: Int, anchor: Int) -> Bool {
  and {
    interval > 0,
    max_spend >= 0,
    anchor >= 0,
  }
}

/// How far `anchor` may lie in the past when the rule is registered, in ms
/// (10 minutes). Enough to build, sign and submit the subscription.
pub const max_anchor_lag = 600_000

/// The subscription start is recent: the registering transaction has a finite
/// upper validity bound no later than `anchor + max_anchor_lag`. The ledger
/// only accepts a transaction before its upper bound, so at registration time
/// `anchor` is at most `max_anchor_lag` ms in the past.
pub fn anchor_recent(validity_range: Interval, anchor: Int) -> Bool {
  when validity_range.upper_bound.bound_type is {
    Finite(upper) -> upper <= anchor + max_anchor_lag
    _ -> False
  }
}

/// End (exclusive) of the `[start, end)` period that contains `time`, where
/// periods are `interval` ms long and the first one starts at `anchor`.
/// Only meaningful for `time >= anchor`.
pub fn period_end(time: Int, anchor: Int, interval: Int) -> Int {
  anchor + ( ( time - anchor ) / interval + 1 ) * interval
}

/// Validate one `Spend` of the wallet.
///
/// - Both validity bounds are finite, start at or after `anchor`, and fall in
///   the same period. That period is the one being charged.
/// - The token outflow is added to the stored amount when the period is the
///   stored one, or starts from zero when it is a later one. Earlier periods
///   are rejected. The total must stay within `max_spend`.
/// - No other asset (lovelace included) may leave the wallet.
/// - The wallet output datum must carry exactly the new state.
///
/// > [!WARNING]
/// > `wallet` must be a `Script` credential, and the transaction must carry an
/// > NFT-bearing wallet input and output whose `spenders` map lists `own_hash`
/// > with a `TokenPeriodState`; otherwise the transaction fails.
pub fn validate_withdraw(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  own_hash: ScriptHash,
  policy_id: PolicyId,
  asset_name: AssetName,
  interval: Int,
  max_spend: Int,
  anchor: Int,
) -> Bool {
  expect params_valid(interval, max_spend, anchor)
  expect Finite(lower) = self.validity_range.lower_bound.bound_type
  expect Finite(upper) = self.validity_range.upper_bound.bound_type
  expect current: TokenPeriodState = withdrawal.own_withdrawal_data_in(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  expect next: TokenPeriodState = withdrawal.own_withdrawal_data(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  let outflow = net_outflow(self, wallet, wallet_token_name)
  let tx_spend = assets.quantity_of(outflow, policy_id, asset_name)
  let period = period_end(lower, anchor, interval)
  let same_period = if self.validity_range.upper_bound.is_inclusive {
    upper < period
  } else {
    upper <= period
  }
  let expected_acc = if current.period == period {
    current.acc_spend + tx_spend
  } else {
    tx_spend
  }
  and {
    lower >= anchor,
    same_period,
    period >= current.period,
    tx_spend >= 0,
    expected_acc <= max_spend,
    only_token_leaves(outflow, policy_id, asset_name),
    next.period == period,
    next.acc_spend == expected_acc,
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

/// Every asset other than the limited token has a net outflow of zero or less.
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
