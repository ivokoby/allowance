//// Validator for the `token_period_limit` smart wallet spender script: the
//// wallet may pay out at most `max_spend` units of the token
//// `(policy_id, asset_name)` per `interval` ms, counted from `anchor`, and
//// nothing else. See `lib/allowance/token_period_limit_logic.ak` for the rules.
////
//// Same shape as contracts-library's `lovelace_spending_period_limit`
//// reference validator (Apache-2.0), with three extra parameters.

use aiken/interval
use allowance/token_period_limit_logic.{
  TokenPeriodState, anchor_recent, initial_state_valid, max_anchor_lag,
  params_valid, validate_withdraw,
}
use cardano/address.{Credential, Script, from_script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/smart_wallet/types.{WalletDatum}
use contracts_library/smart_wallet/withdrawal

validator token_period_limit(
  wallet: Credential,
  wallet_token_name: AssetName,
  policy_id: PolicyId,
  asset_name: AssetName,
  interval: Int,
  max_spend: Int,
  anchor: Int,
) {
  /// Registering the script's stake credential requires usable parameters, a
  /// recent `anchor` (see `anchor_recent`) and the initial state
  /// `{ period: 0, acc_spend: 0 }` in the new wallet datum.
  /// Unregistering is accepted only when the script leaves the wallet (for
  /// example on `Close`), which refunds the registration deposit.
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(d) {
        and {
          params_valid(interval, max_spend, anchor),
          anchor_recent(self.validity_range, anchor),
          initial_state_valid(d),
        }
      },
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    validate_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      policy_id,
      asset_name,
      interval,
      max_spend,
      anchor,
    )
  }

  else(_) {
    fail
  }
}

// ----------------------------------------------------------------- tests
// These run the validator's handlers themselves (not only the logic module),
// with the parameters applied, the way the ledger calls them.

const t_own = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const t_wallet = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const t_tusd = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const t_nft = "wallet"

const t_interval = 300_000

const t_price = 10

/// A subscription that starts at this instant (POSIX ms).
const t_anchor = 1_700_000_000_000

fn t_state(period: Int, acc_spend: Int) -> Data {
  let d: Data = TokenPeriodState { period, acc_spend }
  d
}

fn t_wallet_output(tusd: Int, state: Data) -> Output {
  Output {
    address: from_script(t_wallet),
    value: assets.from_lovelace(3_000_000)
      |> assets.add(t_wallet, t_nft, 1)
      |> assets.add(t_tusd, "tUSD", tusd),
    datum: InlineDatum(
      WalletDatum { spenders: [Pair(t_own, state)], depositors: [] },
    ),
    reference_script: None,
  }
}

fn t_wallet_input(tusd: Int, state: Data) -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
      output_index: 0,
    },
    output: t_wallet_output(tusd, state),
  }
}

/// Run `publish` for a wallet with the given parameters.
fn t_publish(
  interval_ms: Int,
  anchor: Int,
  certificate: Certificate,
  self: Transaction,
) -> Bool {
  token_period_limit.publish(
    Script(t_wallet),
    t_nft,
    t_tusd,
    "tUSD",
    interval_ms,
    t_price,
    anchor,
    Void,
    certificate,
    self,
  )
}

fn t_register() -> Certificate {
  RegisterCredential { credential: Script(t_own), deposit: Never }
}

/// The subscription transaction: creates the wallet with `state`, valid
/// over `[lower, upper]`.
fn t_subscribe(lower: Int, upper: Int, state: Data) -> Transaction {
  Transaction {
    ..placeholder,
    outputs: [t_wallet_output(30, state)],
    validity_range: interval.between(lower, upper),
  }
}

test publish_register_with_fresh_anchor_accepted() {
  t_publish(
    t_interval,
    t_anchor,
    t_register(),
    t_subscribe(t_anchor, t_anchor + 120_000, t_state(0, 0)),
  )
}

test publish_register_at_the_anchor_limit_accepted() {
  t_publish(
    t_interval,
    t_anchor,
    t_register(),
    t_subscribe(t_anchor, t_anchor + max_anchor_lag, t_state(0, 0)),
  )
}

test publish_register_with_future_anchor_accepted() {
  // A free trial: the first period starts one day after subscribing.
  t_publish(
    t_interval,
    t_anchor + 86_400_000,
    t_register(),
    t_subscribe(t_anchor, t_anchor + 120_000, t_state(0, 0)),
  )
}

test publish_register_with_backdated_anchor_rejected() fail {
  // The anchor is one hour before the transaction.
  t_publish(
    t_interval,
    t_anchor - 3_600_000,
    t_register(),
    t_subscribe(t_anchor, t_anchor + 120_000, t_state(0, 0)),
  )
}

test publish_register_past_the_anchor_limit_rejected() fail {
  t_publish(
    t_interval,
    t_anchor,
    t_register(),
    t_subscribe(t_anchor, t_anchor + max_anchor_lag + 1, t_state(0, 0)),
  )
}

test publish_register_without_upper_bound_rejected() fail {
  t_publish(
    t_interval,
    t_anchor,
    t_register(),
    Transaction {
      ..placeholder,
      outputs: [t_wallet_output(30, t_state(0, 0))],
      validity_range: interval.after(t_anchor),
    },
  )
}

test publish_register_with_spent_state_rejected() fail {
  t_publish(
    t_interval,
    t_anchor,
    t_register(),
    t_subscribe(t_anchor, t_anchor + 120_000, t_state(0, 5)),
  )
}

test publish_register_with_zero_interval_rejected() fail {
  t_publish(
    0,
    t_anchor,
    t_register(),
    t_subscribe(t_anchor, t_anchor + 120_000, t_state(0, 0)),
  )
}

test publish_unregister_on_close_accepted() {
  // Close: the wallet input lists the script and there is no wallet output.
  t_publish(
    t_interval,
    t_anchor,
    UnregisterCredential { credential: Script(t_own), refund: Never },
    Transaction {
      ..placeholder,
      inputs: [t_wallet_input(30, t_state(0, 0))],
      validity_range: interval.between(t_anchor, t_anchor + 120_000),
    },
  )
}

test publish_unregister_while_still_listed_rejected() fail {
  // Unregistering out of band would block every charge: the wallet keeps the
  // script in its datum.
  t_publish(
    t_interval,
    t_anchor,
    UnregisterCredential { credential: Script(t_own), refund: Never },
    Transaction {
      ..placeholder,
      inputs: [t_wallet_input(30, t_state(0, 0))],
      outputs: [t_wallet_output(30, t_state(0, 0))],
      validity_range: interval.between(t_anchor, t_anchor + 120_000),
    },
  )
}

/// Run `withdraw` for a charge of `before - after` tUSD over `[lower, upper]`.
fn t_charge(
  lower: Int,
  upper: Int,
  before: Int,
  after: Int,
  current: Data,
  next: Data,
) -> Bool {
  token_period_limit.withdraw(
    Script(t_wallet),
    t_nft,
    t_tusd,
    "tUSD",
    t_interval,
    t_price,
    t_anchor,
    Void,
    Script(t_own),
    Transaction {
      ..placeholder,
      inputs: [t_wallet_input(before, current)],
      outputs: [t_wallet_output(after, next)],
      validity_range: interval.between(lower, upper),
    },
  )
}

test withdraw_first_charge_accepted() {
  t_charge(
    t_anchor + 1_000,
    t_anchor + 60_000,
    30,
    20,
    t_state(0, 0),
    t_state(t_anchor + t_interval, 10),
  )
}

test withdraw_second_charge_same_period_rejected() fail {
  t_charge(
    t_anchor + 120_000,
    t_anchor + 180_000,
    20,
    10,
    t_state(t_anchor + t_interval, 10),
    t_state(t_anchor + t_interval, 20),
  )
}

test withdraw_charge_in_next_period_accepted() {
  let end = t_anchor + 2 * t_interval
  t_charge(
    t_anchor + t_interval,
    t_anchor + t_interval + 60_000,
    20,
    10,
    t_state(t_anchor + t_interval, 10),
    t_state(end, 10),
  )
}

test withdraw_from_a_stake_key_rejected() fail {
  token_period_limit.withdraw(
    Script(t_wallet),
    t_nft,
    t_tusd,
    "tUSD",
    t_interval,
    t_price,
    t_anchor,
    Void,
    address.VerificationKey(t_own),
    placeholder,
  )
}
