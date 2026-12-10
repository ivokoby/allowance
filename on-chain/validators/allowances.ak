//// Validator for the `allowances` smart wallet spender script: the table of
//// permissions of one Allowance account. See `lib/allowance/table.ak` for the
//// rules.
////
//// Same shape as contracts-library's reference spender validators
//// (Apache-2.0): pinned to one wallet by its credential and NFT name, with its
//// state in the wallet datum's `spenders` map.

use aiken/interval
use allowance/table.{
  Action, Allowance, Charge, Key, Manage, Receipt, initial_table_valid,
  max_anchor_lag, validate_charge, validate_manage,
}
use cardano/address.{Credential, Script, VerificationKey, from_script}
use cardano/assets.{AssetName}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/smart_wallet/types.{WalletDatum}
use contracts_library/smart_wallet/withdrawal

validator allowances(
  wallet: Credential,
  wallet_token_name: AssetName,
  owner: Credential,
) {
  /// Registering the script's stake credential requires a valid first table
  /// in the new wallet datum (`initial_table_valid`). Unregistering is
  /// accepted only when the script leaves the wallet (on `Close`), which
  /// refunds the registration deposit.
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(table) { initial_table_valid(table, self.validity_range) },
    )
  }

  /// Runs on every `Spend` of the account: the owner manages it, or a
  /// spender charges one row.
  withdraw(action: Action, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    when action is {
      Manage ->
        validate_manage(self, wallet, wallet_token_name, own_hash, owner)
      Charge { index } ->
        validate_charge(self, wallet, wallet_token_name, own_hash, index)
    }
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

const t_owner = #"00000000000000000000000000000000000000000000000000000001"

const t_merchant = #"00000000000000000000000000000000000000000000000000000002"

const t_payout = #"00000000000000000000000000000000000000000000000000000003"

const t_nft = "allowance"

const t_interval = 300_000

const t_price = 10

/// A row that starts at this instant (POSIX ms).
const t_anchor = 1_700_000_000_000

fn t_row(anchor: Int, period: Int, acc_spend: Int) -> Allowance {
  Allowance {
    label: "pro",
    spender: Key { hash: t_merchant },
    recipient: address.from_verification_key(t_payout),
    policy_id: t_tusd,
    asset_name: "tUSD",
    max_spend: t_price,
    interval: t_interval,
    anchor,
    period,
    acc_spend,
  }
}

fn t_wallet_output(tusd: Int, table: List<Allowance>) -> Output {
  let data: Data = table
  Output {
    address: from_script(t_wallet),
    value: assets.from_lovelace(3_000_000)
      |> assets.add(t_wallet, t_nft, 1)
      |> assets.add(t_tusd, "tUSD", tusd),
    datum: InlineDatum(
      WalletDatum { spenders: [Pair(t_own, data)], depositors: [] },
    ),
    reference_script: None,
  }
}

fn t_wallet_input(tusd: Int, table: List<Allowance>) -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
      output_index: 0,
    },
    output: t_wallet_output(tusd, table),
  }
}

fn t_publish(certificate: Certificate, self: Transaction) -> Bool {
  allowances.publish(
    Script(t_wallet),
    t_nft,
    VerificationKey(t_owner),
    Void,
    certificate,
    self,
  )
}

fn t_register() -> Certificate {
  RegisterCredential { credential: Script(t_own), deposit: Never }
}

/// The transaction that creates the account with `table`, valid over
/// `[lower, upper]`.
fn t_create(lower: Int, upper: Int, table: List<Allowance>) -> Transaction {
  Transaction {
    ..placeholder,
    outputs: [t_wallet_output(30, table)],
    validity_range: interval.between(lower, upper),
  }
}

test publish_register_with_an_empty_table_accepted() {
  t_publish(t_register(), t_create(t_anchor, t_anchor + 120_000, []))
}

test publish_register_with_a_fresh_row_accepted() {
  t_publish(
    t_register(),
    t_create(t_anchor, t_anchor + 120_000, [t_row(t_anchor, 0, 0)]),
  )
}

test publish_register_with_a_future_row_accepted() {
  // A free trial: the first period starts one day after subscribing.
  t_publish(
    t_register(),
    t_create(t_anchor, t_anchor + 120_000, [t_row(t_anchor + 86_400_000, 0, 0)]),
  )
}

test publish_register_with_a_backdated_row_rejected() fail {
  // The row starts one hour before the transaction.
  t_publish(
    t_register(),
    t_create(t_anchor, t_anchor + 120_000, [t_row(t_anchor - 3_600_000, 0, 0)]),
  )
}

test publish_register_past_the_anchor_limit_rejected() fail {
  t_publish(
    t_register(),
    t_create(t_anchor, t_anchor + max_anchor_lag + 1, [t_row(t_anchor, 0, 0)]),
  )
}

test publish_register_without_upper_bound_rejected() fail {
  t_publish(
    t_register(),
    Transaction {
      ..placeholder,
      outputs: [t_wallet_output(30, [t_row(t_anchor, 0, 0)])],
      validity_range: interval.after(t_anchor),
    },
  )
}

test publish_register_with_a_spent_row_rejected() fail {
  t_publish(
    t_register(),
    t_create(t_anchor, t_anchor + 120_000, [t_row(t_anchor, 0, 5)]),
  )
}

test publish_unregister_on_close_accepted() {
  // Close: the wallet input lists the script and there is no wallet output.
  t_publish(
    UnregisterCredential { credential: Script(t_own), refund: Never },
    Transaction {
      ..placeholder,
      inputs: [t_wallet_input(30, [t_row(t_anchor, 0, 0)])],
      validity_range: interval.between(t_anchor, t_anchor + 120_000),
    },
  )
}

test publish_unregister_while_still_listed_rejected() fail {
  // Unregistering out of band would block every charge: the wallet keeps the
  // script in its datum.
  t_publish(
    UnregisterCredential { credential: Script(t_own), refund: Never },
    Transaction {
      ..placeholder,
      inputs: [t_wallet_input(30, [t_row(t_anchor, 0, 0)])],
      outputs: [t_wallet_output(30, [t_row(t_anchor, 0, 0)])],
      validity_range: interval.between(t_anchor, t_anchor + 120_000),
    },
  )
}

fn t_withdraw(action: Action, self: Transaction) -> Bool {
  allowances.withdraw(
    Script(t_wallet),
    t_nft,
    VerificationKey(t_owner),
    action,
    Script(t_own),
    self,
  )
}

/// A charge of `before - after` tUSD over `[lower, upper]`, paid to the
/// payout address with the receipt of the period ending at `period`.
fn t_charge(
  lower: Int,
  upper: Int,
  before: Int,
  after: Int,
  current: Allowance,
  next: Allowance,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [t_wallet_input(before, [current])],
    outputs: [
      t_wallet_output(after, [next]),
      Output {
        address: address.from_verification_key(t_payout),
        value: assets.from_lovelace(1_200_000)
          |> assets.add(t_tusd, "tUSD", before - after),
        datum: InlineDatum(
          Receipt { wallet: t_wallet, label: "pro", period: next.period },
        ),
        reference_script: None,
      },
    ],
    validity_range: interval.between(lower, upper),
    extra_signatories: [t_merchant],
  }
}

test withdraw_first_charge_accepted() {
  t_withdraw(
    Charge { index: 0 },
    t_charge(
      t_anchor + 1_000,
      t_anchor + 60_000,
      30,
      20,
      t_row(t_anchor, 0, 0),
      t_row(t_anchor, t_anchor + t_interval, 10),
    ),
  )
}

test withdraw_second_charge_same_period_rejected() fail {
  t_withdraw(
    Charge { index: 0 },
    t_charge(
      t_anchor + 120_000,
      t_anchor + 180_000,
      20,
      10,
      t_row(t_anchor, t_anchor + t_interval, 10),
      t_row(t_anchor, t_anchor + t_interval, 20),
    ),
  )
}

test withdraw_charge_in_next_period_accepted() {
  t_withdraw(
    Charge { index: 0 },
    t_charge(
      t_anchor + t_interval,
      t_anchor + t_interval + 60_000,
      20,
      10,
      t_row(t_anchor, t_anchor + t_interval, 10),
      t_row(t_anchor, t_anchor + 2 * t_interval, 10),
    ),
  )
}

test withdraw_charge_as_manage_rejected() fail {
  // The merchant labels its charge `Manage` to skip the budget: that action
  // needs the owner's signature.
  t_withdraw(
    Manage,
    t_charge(
      t_anchor + 1_000,
      t_anchor + 60_000,
      30,
      0,
      t_row(t_anchor, 0, 0),
      t_row(t_anchor, 0, 0),
    ),
  )
}

test withdraw_manage_by_the_owner_accepted() {
  // The owner removes the row and takes 10 tUSD out.
  t_withdraw(
    Manage,
    Transaction {
      ..placeholder,
      inputs: [t_wallet_input(30, [t_row(t_anchor, 0, 0)])],
      outputs: [t_wallet_output(20, [])],
      extra_signatories: [t_owner],
    },
  )
}

test withdraw_from_a_stake_key_rejected() fail {
  allowances.withdraw(
    Script(t_wallet),
    t_nft,
    VerificationKey(t_owner),
    Manage,
    VerificationKey(t_own),
    placeholder,
  )
}
