//// The Allowance account: a smart wallet whose only authority over spending
//// is its delegated rules, deployed once and shared by every account.
////
//// This is a fork of contracts-library's reference `smart_wallet` validator
//// (v0.2.0, Apache-2.0). It keeps the library's `WalletDatum` (delegated
//// `spenders` and `depositors` scripts), its redeemers, and its `Deposit`
//// and withdrawal checks. What changes:
////
//// 1. No parameters. The reference wallet is one script per wallet (a seed
////    output and an admin are compiled in), so every transaction carries
////    its own copy of the code. This script is the same for everyone: it is
////    stored once on chain and every transaction refers to it, which makes
////    a charge much cheaper. An account is a UTxO at this script holding one
////    NFT of this script's policy; the NFT proves the UTxO was created
////    through `Mint`, with its rules run on its first state.
//// 2. No M-of-N signature floor and no admin. A spend is authorized by the
////    account's spender rules alone: the `allowances` rule decides, row by
////    row, who may take what, and it knows the account's owner. One account
////    can then serve many merchants and agents.
//// 3. A spend needs at least one spender rule. Without the signature floor,
////    a wallet with no rules would be open to anyone.
//// 4. `UpdatePermissions` is refused. The rules of an account are fixed when
////    it is created; merchants can rely on the rules they verified.
//// 5. What a spend may move is left to the spender rules (the reference
////    wallet never lets a spend add value). The owner can then add a
////    subscription and fund it in one transaction.
//// 6. `Close` is authorized by the spender rules too, and burns the NFT.
////    Rules are shared, so nothing is unregistered.
//// 7. One account per transaction (`single_input`).

use aiken/collection/list
use allowance/table.{wallet_token_name}
use allowance/wallet
use cardano/address.{Credential, Script, from_script}
use cardano/assets.{PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, find_input,
  placeholder,
}
use contracts_library/smart_wallet/checks
use contracts_library/smart_wallet/mint.{validate_burn}
use contracts_library/smart_wallet/types.{
  Burn, Close, Deposit, Mint, MintRedeemer, Spend, SpendRedeemer,
  UpdatePermissions, WalletDatum,
}

validator account {
  spend(
    datum: Option<WalletDatum>,
    redeemer: SpendRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(wallet_datum) = datum
    expect Some(own_input) = find_input(self.inputs, own_ref)
    let own = own_input.output.address.payment_credential
    expect Script(own_hash) = own
    expect assets.has_nft(own_input.output.value, own_hash, wallet_token_name)
    expect wallet.single_input(self, own)
    let rules_approve = and {
      !list.is_empty(wallet_datum.spenders),
      checks.withdrawals_invoked(wallet_datum.spenders, self.withdrawals),
    }
    when redeemer is {
      // The spender rules run and approve, and the account continues.
      Spend -> and {
          rules_approve,
          wallet.continuation(
            wallet_datum,
            own_input.output.address,
            own_hash,
            wallet_token_name,
            self,
          ),
        }
      // The depositor rules run and approve; funds are only added.
      Deposit { out_ix } ->
        checks.validate_deposit(out_ix, own_ref, wallet_token_name, self)
      // The spender rules run and approve, and the NFT is burned.
      Close -> rules_approve && wallet.burned(self, own_hash)
      UpdatePermissions { .. } -> False
    }
  }

  mint(redeemer: MintRedeemer, own_policy: PolicyId, self: Transaction) {
    when redeemer is {
      Mint { .. } ->
        wallet.validate_creation(own_policy, wallet_token_name, self)
      Burn -> validate_burn(own_policy, self)
    }
  }

  else(_) {
    fail
  }
}

// ----------------------------------------------------------------- tests
// The handlers run the way the ledger calls them. The library's own tests
// cover its predicates in depth; these cover what this fork changes and the
// paths an account relies on. What a rule allows is tested in
// `allowance/table`.

const t_wallet_ref =
  OutputReference {
    transaction_id: #"2222222222222222222222222222222222222222222222222222222222222222",
    output_index: 0,
  }

const t_other_ref =
  OutputReference {
    transaction_id: #"3333333333333333333333333333333333333333333333333333333333333333",
    output_index: 0,
  }

/// The account script's own hash (its policy and payment credential).
const t_wallet = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

/// The `allowances` rule, and some other script.
const t_rule = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const t_other = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const t_tusd = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const t_owner = #"00000000000000000000000000000000000000000000000000000001"

const t_stranger = #"00000000000000000000000000000000000000000000000000000009"

/// An account datum whose rule state is `state` (opaque to this validator).
fn t_datum(state: Data) -> WalletDatum {
  let stateless: Data = 0
  WalletDatum {
    spenders: [Pair(t_rule, state)],
    depositors: [Pair(t_rule, stateless)],
  }
}

fn t_output(lovelace: Int, tusd: Int, datum: WalletDatum) -> Output {
  Output {
    address: from_script(t_wallet),
    value: assets.from_lovelace(lovelace)
      |> assets.add(t_wallet, wallet_token_name, 1)
      |> assets.add(t_tusd, "tUSD", tusd),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn t_input(lovelace: Int, tusd: Int, datum: WalletDatum) -> Input {
  Input {
    output_reference: t_wallet_ref,
    output: t_output(lovelace, tusd, datum),
  }
}

fn t_spend(
  datum: WalletDatum,
  redeemer: SpendRedeemer,
  self: Transaction,
) -> Bool {
  account.spend(Some(datum), redeemer, t_wallet_ref, self)
}

/// A spend that takes the account from 30 to 20 tUSD and moves its rule
/// state from 0 to 1, with `withdrawals` invoked.
fn t_payout(withdrawals: Pairs<Credential, Int>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [t_input(3_000_000, 30, t_datum(0))],
    outputs: [t_output(3_000_000, 20, t_datum(1))],
    withdrawals,
  }
}

fn t_rule_runs() -> Pairs<Credential, Int> {
  [Pair(Script(t_rule), 0)]
}

test spend_with_the_rule_invoked_accepted() {
  t_spend(t_datum(0), Spend, t_payout(t_rule_runs()))
}

test spend_without_the_rule_rejected() {
  !t_spend(t_datum(0), Spend, t_payout([]))
}

test spend_with_another_script_invoked_rejected() {
  !t_spend(t_datum(0), Spend, t_payout([Pair(Script(t_other), 0)]))
}

test spend_signed_by_the_owner_without_the_rule_rejected() {
  // Not even the owner's signature replaces the rules: there is no key floor.
  !t_spend(
    t_datum(0),
    Spend,
    Transaction { ..t_payout([]), extra_signatories: [t_owner] },
  )
}

test spend_of_a_wallet_without_rules_rejected() {
  // With no spender rule nothing would guard the funds.
  let open = WalletDatum { spenders: [], depositors: [] }
  !t_spend(
    open,
    Spend,
    Transaction {
      ..placeholder,
      inputs: [t_input(3_000_000, 30, open)],
      outputs: [t_output(3_000_000, 20, open)],
    },
  )
}

test spend_that_drops_the_rule_rejected() {
  let stripped = WalletDatum { ..t_datum(0), spenders: [] }
  !t_spend(
    t_datum(0),
    Spend,
    Transaction {
      ..t_payout(t_rule_runs()),
      outputs: [t_output(3_000_000, 20, stripped)],
    },
  )
}

test spend_that_swaps_the_rule_rejected() {
  let any: Data = 0
  let swapped = WalletDatum { ..t_datum(0), spenders: [Pair(t_other, any)] }
  !t_spend(
    t_datum(0),
    Spend,
    Transaction {
      ..t_payout(t_rule_runs()),
      outputs: [t_output(3_000_000, 20, swapped)],
    },
  )
}

test spend_that_adds_a_rule_rejected() {
  let any: Data = 0
  let more = WalletDatum {
    ..t_datum(1),
    spenders: [Pair(t_rule, any), Pair(t_other, any)],
  }
  !t_spend(
    t_datum(0),
    Spend,
    Transaction {
      ..t_payout(t_rule_runs()),
      outputs: [t_output(3_000_000, 20, more)],
    },
  )
}

test spend_that_changes_the_deposit_rules_rejected() {
  let changed = WalletDatum { ..t_datum(1), depositors: [] }
  !t_spend(
    t_datum(0),
    Spend,
    Transaction {
      ..t_payout(t_rule_runs()),
      outputs: [t_output(3_000_000, 20, changed)],
    },
  )
}

test spend_that_adds_value_is_left_to_the_rules() {
  // The owner adds a row and funds it in one transaction: the rule decides.
  t_spend(
    t_datum(0),
    Spend,
    Transaction {
      ..t_payout(t_rule_runs()),
      outputs: [t_output(4_000_000, 45, t_datum(1))],
    },
  )
}

test spend_that_moves_the_account_rejected() {
  let moved = Output {
    ..t_output(3_000_000, 20, t_datum(1)),
    address: address.with_delegation_key(from_script(t_wallet), t_stranger),
  }
  !t_spend(
    t_datum(0),
    Spend,
    Transaction { ..t_payout(t_rule_runs()), outputs: [moved] },
  )
}

test spend_that_drops_the_nft_rejected() {
  let bare = Output {
    ..t_output(3_000_000, 20, t_datum(1)),
    value: assets.from_lovelace(3_000_000) |> assets.add(t_tusd, "tUSD", 20),
  }
  !t_spend(
    t_datum(0),
    Spend,
    Transaction { ..t_payout(t_rule_runs()), outputs: [bare] },
  )
}

test spend_that_attaches_a_script_rejected() {
  let heavy = Output {
    ..t_output(3_000_000, 20, t_datum(1)),
    reference_script: Some(t_other),
  }
  !t_spend(
    t_datum(0),
    Spend,
    Transaction { ..t_payout(t_rule_runs()), outputs: [heavy] },
  )
}

test spend_that_splits_the_account_rejected() {
  // A second output at the script, without the NFT, could never be spent.
  let stray = Output {
    ..t_output(2_000_000, 5, t_datum(1)),
    value: assets.from_lovelace(2_000_000) |> assets.add(t_tusd, "tUSD", 5),
  }
  !t_spend(
    t_datum(0),
    Spend,
    Transaction {
      ..t_payout(t_rule_runs()),
      outputs: [t_output(3_000_000, 15, t_datum(1)), stray],
    },
  )
}

test spend_without_a_continuation_rejected() {
  !t_spend(
    t_datum(0),
    Spend,
    Transaction { ..t_payout(t_rule_runs()), outputs: [] },
  )
}

test spend_of_a_utxo_without_the_nft_rejected() fail {
  // Anyone can send a UTxO to the script address; without the NFT it is not
  // an account and nothing can spend it.
  let fake = Input {
    output_reference: t_wallet_ref,
    output: Output {
      address: from_script(t_wallet),
      value: assets.from_lovelace(3_000_000),
      datum: InlineDatum(t_datum(0)),
      reference_script: None,
    },
  }
  t_spend(
    t_datum(0),
    Spend,
    Transaction { ..placeholder, inputs: [fake], withdrawals: t_rule_runs() },
  )
}

test two_accounts_in_one_transaction_rejected() fail {
  // One run of the rule and one continuing output would stand for both.
  let second = Input {
    output_reference: t_other_ref,
    output: t_output(3_000_000, 500, t_datum(0)),
  }
  t_spend(
    t_datum(0),
    Spend,
    Transaction {
      ..t_payout(t_rule_runs()),
      inputs: [t_input(3_000_000, 30, t_datum(0)), second],
    },
  )
}

test update_permissions_refused() {
  !t_spend(
    t_datum(0),
    UpdatePermissions { out_ix: 0 },
    Transaction {
      ..placeholder,
      inputs: [t_input(3_000_000, 30, t_datum(0))],
      outputs: [t_output(3_000_000, 30, t_datum(0))],
      withdrawals: t_rule_runs(),
      extra_signatories: [t_owner],
    },
  )
}

/// A deposit that takes the account from 30 to `after` tUSD.
fn t_deposit(after: Int, withdrawals: Pairs<Credential, Int>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [t_input(3_000_000, 30, t_datum(0))],
    outputs: [t_output(3_000_000, after, t_datum(0))],
    withdrawals,
  }
}

test deposit_with_the_rule_invoked_accepted() {
  t_spend(t_datum(0), Deposit { out_ix: 0 }, t_deposit(40, t_rule_runs()))
}

test deposit_without_the_rule_rejected() {
  !t_spend(t_datum(0), Deposit { out_ix: 0 }, t_deposit(40, []))
}

test deposit_that_takes_funds_rejected() {
  !t_spend(t_datum(0), Deposit { out_ix: 0 }, t_deposit(29, t_rule_runs()))
}

test deposit_that_rewrites_the_state_rejected() {
  // A deposit must keep the spender rules and their data exactly as they are.
  !t_spend(
    t_datum(0),
    Deposit { out_ix: 0 },
    Transaction {
      ..t_deposit(40, t_rule_runs()),
      outputs: [t_output(3_000_000, 40, t_datum(1))],
    },
  )
}

/// Close: the account is spent, nothing continues, the NFT is burned.
fn t_close(withdrawals: Pairs<Credential, Int>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [t_input(3_000_000, 30, t_datum(0))],
    mint: assets.from_asset(t_wallet, wallet_token_name, -1),
    withdrawals,
  }
}

test close_with_the_rule_invoked_accepted() {
  // Whether the closer is the owner is the rule's decision (`Manage`).
  t_spend(t_datum(0), Close, t_close(t_rule_runs()))
}

test close_without_the_rule_rejected() {
  !t_spend(
    t_datum(0),
    Close,
    Transaction { ..t_close([]), extra_signatories: [t_owner] },
  )
}

test close_without_burning_the_nft_rejected() {
  // The NFT must not survive outside an account.
  !t_spend(
    t_datum(0),
    Close,
    Transaction { ..t_close(t_rule_runs()), mint: assets.zero },
  )
}

test close_that_mints_instead_rejected() {
  !t_spend(
    t_datum(0),
    Close,
    Transaction {
      ..t_close(t_rule_runs()),
      mint: assets.from_asset(t_wallet, wallet_token_name, 1),
    },
  )
}

/// Create an account: the NFT is minted into the only output at the script,
/// and its rule runs.
fn t_create() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: t_other_ref,
        output: Output {
          address: address.from_verification_key(t_owner),
          value: assets.from_lovelace(50_000_000),
          datum: NoDatum,
          reference_script: None,
        },
      },
    ],
    outputs: [t_output(3_000_000, 30, t_datum(0))],
    mint: assets.from_asset(t_wallet, wallet_token_name, 1),
    withdrawals: t_rule_runs(),
  }
}

fn t_mint(redeemer: MintRedeemer, self: Transaction) -> Bool {
  account.mint(redeemer, t_wallet, self)
}

test create_with_the_rule_invoked_accepted() {
  // The rule validates the first state (`Open`): owner, seed, fresh rows.
  t_mint(Mint { out_ix: 0 }, t_create())
}

test create_without_the_rule_rejected() {
  // A listed rule that does not run never validated the first state.
  !t_mint(Mint { out_ix: 0 }, Transaction { ..t_create(), withdrawals: [] })
}

test create_without_rules_rejected() {
  let open = WalletDatum { spenders: [], depositors: [] }
  !t_mint(
    Mint { out_ix: 0 },
    Transaction { ..t_create(), outputs: [t_output(3_000_000, 30, open)] },
  )
}

test create_minting_two_nfts_rejected() {
  !t_mint(
    Mint { out_ix: 0 },
    Transaction {
      ..t_create(),
      mint: assets.from_asset(t_wallet, wallet_token_name, 2),
    },
  )
}

test create_minting_another_name_rejected() {
  !t_mint(
    Mint { out_ix: 0 },
    Transaction { ..t_create(), mint: assets.from_asset(t_wallet, "other", 1) },
  )
}

test create_keeping_the_nft_outside_the_script_rejected() {
  // The NFT goes to a key address: it would be a loose proof of nothing.
  let loose = Output {
    ..t_output(3_000_000, 30, t_datum(0)),
    address: address.from_verification_key(t_stranger),
  }
  !t_mint(Mint { out_ix: 0 }, Transaction { ..t_create(), outputs: [loose] })
}

test create_two_outputs_at_the_script_rejected() {
  let bare = Output {
    ..t_output(3_000_000, 0, t_datum(0)),
    value: assets.from_lovelace(3_000_000),
  }
  !t_mint(
    Mint { out_ix: 0 },
    Transaction {
      ..t_create(),
      outputs: [t_output(3_000_000, 30, t_datum(0)), bare],
    },
  )
}

test create_while_spending_an_account_rejected() {
  // Creation never mixes with a spend: the rule runs once, for one account.
  !t_mint(
    Mint { out_ix: 0 },
    Transaction { ..t_create(), inputs: [t_input(3_000_000, 30, t_datum(0))] },
  )
}

test create_with_a_script_attached_rejected() {
  let heavy = Output {
    ..t_output(3_000_000, 30, t_datum(0)),
    reference_script: Some(t_other),
  }
  !t_mint(Mint { out_ix: 0 }, Transaction { ..t_create(), outputs: [heavy] })
}

test burn_of_one_nft_accepted() {
  t_mint(Burn, t_close(t_rule_runs()))
}

test burn_of_two_nfts_rejected() {
  !t_mint(
    Burn,
    Transaction {
      ..t_close(t_rule_runs()),
      mint: assets.from_asset(t_wallet, wallet_token_name, -2),
    },
  )
}
