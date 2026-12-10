//// Validator for the `allowances` smart wallet spender script: the table of
//// permissions of every Allowance account. See `lib/allowance/table.ak` for
//// the rules.
////
//// It is a withdraw-0 script in the sense of contracts-library's smart wallet
//// (Apache-2.0): an account lists its hash in its `spenders` and
//// `depositors` maps, and the account validator requires it to run. Unlike
//// the library's reference spender scripts, it is not pinned to one wallet:
//// `wallet` is the shared account script, so this script is deployed and
//// registered once and serves every account.

use aiken/interval
use allowance/table.{
  AccountState, Action, Allowance, Charge, Key, Manage, Open, Receipt, TopUp,
  validate_charge, validate_manage, validate_open, validate_top_up,
  wallet_token_name,
}
use cardano/address.{Credential, Script, VerificationKey, from_script}
use cardano/assets
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/smart_wallet/types.{WalletDatum}

validator allowances(wallet: Credential) {
  /// Anyone may register the script's stake credential (it must be
  /// registered for withdrawals to run). Nothing else is ever published:
  /// the script can never be unregistered, so it keeps working for every
  /// account, and it never delegates.
  publish(_redeemer: Data, certificate: Certificate, _self: Transaction) {
    when certificate is {
      RegisterCredential { .. } -> True
      _ -> False
    }
  }

  /// Runs whenever an account is created, spent or topped up.
  withdraw(action: Action, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    when action is {
      Open -> validate_open(self, wallet, own_hash)
      Manage -> validate_manage(self, wallet, own_hash)
      Charge { index } -> validate_charge(self, wallet, own_hash, index)
      TopUp -> validate_top_up(self, wallet, own_hash)
    }
  }

  else(_) {
    fail
  }
}

// ----------------------------------------------------------------- tests
// These run the validator's handlers themselves (not only the logic module),
// with the parameter applied, the way the ledger calls them.

const t_own = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const t_wallet = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const t_tusd = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const t_owner = #"00000000000000000000000000000000000000000000000000000001"

const t_merchant = #"00000000000000000000000000000000000000000000000000000002"

const t_payout = #"00000000000000000000000000000000000000000000000000000003"

const t_interval = 300_000

const t_price = 10

/// A row that starts at this instant (POSIX ms).
const t_anchor = 1_700_000_000_000

const t_seed =
  OutputReference {
    transaction_id: #"1111111111111111111111111111111111111111111111111111111111111111",
    output_index: 0,
  }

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
  let state: Data = AccountState {
    owner: VerificationKey(t_owner),
    seed: t_seed,
    table,
  }
  let stateless: Data = 0
  Output {
    address: from_script(t_wallet),
    value: assets.from_lovelace(3_000_000)
      |> assets.add(t_wallet, wallet_token_name, 1)
      |> assets.add(t_tusd, "tUSD", tusd),
    datum: InlineDatum(
      WalletDatum {
        spenders: [Pair(t_own, state)],
        depositors: [Pair(t_own, stateless)],
      },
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

fn t_publish(certificate: Certificate) -> Bool {
  allowances.publish(Script(t_wallet), Void, certificate, placeholder)
}

test publish_register_accepted() {
  t_publish(RegisterCredential { credential: Script(t_own), deposit: Never })
}

test publish_unregister_rejected() {
  // Unregistering would stop every account: nobody can.
  !t_publish(UnregisterCredential { credential: Script(t_own), refund: Never })
}

fn t_withdraw(action: Action, self: Transaction) -> Bool {
  allowances.withdraw(Script(t_wallet), action, Script(t_own), self)
}

/// The transaction that opens the account with `table`, valid over
/// `[lower, upper]`, signed by `signers`.
fn t_open(
  lower: Int,
  upper: Int,
  table: List<Allowance>,
  signers: List<ByteArray>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: t_seed,
        output: Output {
          address: address.from_verification_key(t_owner),
          value: assets.from_lovelace(50_000_000),
          datum: NoDatum,
          reference_script: None,
        },
      },
    ],
    outputs: [t_wallet_output(30, table)],
    mint: assets.from_asset(t_wallet, wallet_token_name, 1),
    validity_range: interval.between(lower, upper),
    extra_signatories: signers,
  }
}

test withdraw_open_accepted() {
  t_withdraw(
    Open,
    t_open(t_anchor, t_anchor + 120_000, [t_row(t_anchor, 0, 0)], [t_owner]),
  )
}

test withdraw_open_by_someone_else_rejected() {
  !t_withdraw(
    Open,
    t_open(t_anchor, t_anchor + 120_000, [t_row(t_anchor, 0, 0)], [t_merchant]),
  )
}

test withdraw_open_with_a_backdated_row_rejected() {
  // The row starts one hour before the transaction.
  !t_withdraw(
    Open,
    t_open(
      t_anchor,
      t_anchor + 120_000,
      [t_row(t_anchor - 3_600_000, 0, 0)],
      [t_owner],
    ),
  )
}

test withdraw_open_as_manage_rejected() fail {
  // `Manage` needs an account to spend: it cannot stand in for `Open` and
  // skip the checks on the first state.
  t_withdraw(
    Manage,
    t_open(
      t_anchor,
      t_anchor + 120_000,
      [t_row(t_anchor - 3_600_000, 0, 0)],
      [t_owner],
    ),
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
          Receipt { account: t_seed, label: "pro", period: next.period },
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
  // needs the owner's authorization.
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

test withdraw_charge_as_top_up_rejected() {
  // `TopUp` lets nothing leave.
  !t_withdraw(
    TopUp,
    t_charge(
      t_anchor + 1_000,
      t_anchor + 60_000,
      30,
      20,
      t_row(t_anchor, 0, 0),
      t_row(t_anchor, 0, 0),
    ),
  )
}

test withdraw_charge_as_open_rejected() fail {
  t_withdraw(
    Open,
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

test withdraw_top_up_by_anyone_accepted() {
  t_withdraw(
    TopUp,
    Transaction {
      ..placeholder,
      inputs: [t_wallet_input(30, [t_row(t_anchor, 0, 0)])],
      outputs: [t_wallet_output(45, [t_row(t_anchor, 0, 0)])],
    },
  )
}

test withdraw_without_an_account_rejected() fail {
  // Run on its own, the script approves nothing.
  t_withdraw(
    Manage,
    Transaction { ..placeholder, extra_signatories: [t_owner] },
  )
}

test withdraw_from_a_stake_key_rejected() fail {
  allowances.withdraw(
    Script(t_wallet),
    Manage,
    VerificationKey(t_own),
    placeholder,
  )
}
