//// The Allowance account: a smart wallet whose only authority over spending
//// is its delegated rules.
////
//// This is a fork of contracts-library's reference `smart_wallet` validator
//// (v0.2.0, Apache-2.0), built from the same reusable predicates in
//// `contracts_library/smart_wallet`. What changes:
////
//// 1. No M-of-N signature floor read from a Settings UTxO. The reference
////    wallet lets one fixed group of members spend, so a wallet can serve one
////    merchant. Here a spend is authorized by the wallet's spender rules
////    alone: the `allowances` rule decides, row by row, who may take what. One
////    account can then serve many merchants and agents.
//// 2. A spend needs at least one spender rule. Without the signature floor,
////    a wallet with no rules would be open to anyone; this one is closed.
//// 3. `UpdatePermissions` is refused. The rules of an account are fixed when
////    it is created; to change them the owner closes it and opens a new one.
////    Merchants can rely on the rules they verified, and the script is smaller,
////    which makes every charge cheaper.
//// 4. A spend may add lovelace to the wallet, and nothing else. The wallet
////    datum grows when the owner adds a row to the table, and a bigger UTxO
////    must hold more lovelace; this lets the same transaction bring it. Every
////    other asset still enters only through `Deposit` and its rules.

use aiken/collection/list
use cardano/address.{Credential, Script, VerificationKey, from_script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Publish, Transaction,
  find_input, placeholder,
}
use contracts_library/smart_wallet/checks
use contracts_library/smart_wallet/mint.{validate_burn, validate_mint}
use contracts_library/smart_wallet/types.{
  Burn, Close, Deposit, Mint, MintRedeemer, Spend, SpendRedeemer,
  UpdatePermissions, WalletDatum,
}

/// More lovelace than will ever exist (the supply is capped at 45 * 10^15).
const max_lovelace = 45_000_000_000_000_000

/// A wallet UTxO is identified by the NFT minted under this script's own
/// policy (one-shot, via `seed_utxo`). Its datum carries the delegated
/// `spenders` and `depositors` maps.
///
/// - `Spend`: every spender rule in the datum runs and approves, and the
///   wallet survives at the same address, without gaining value, with the
///   same rules.
/// - `Deposit`: every depositor rule runs and approves; funds are only added.
/// - `Close`: the `admin` authorizes, the NFT is burned and every rule is
///   unregistered. Whatever the wallet holds is released.
validator account(
  seed_utxo: OutputReference,
  wallet_token_name: AssetName,
  admin: Credential,
) {
  spend(
    datum: Option<WalletDatum>,
    redeemer: SpendRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(wallet_datum) = datum
    expect Some(own_input) = find_input(self.inputs, own_ref)
    expect Script(own_hash) = own_input.output.address.payment_credential
    expect assets.has_nft(own_input.output.value, own_hash, wallet_token_name)
    when redeemer is {
      Spend -> and {
          !list.is_empty(wallet_datum.spenders),
          checks.withdrawals_invoked(wallet_datum.spenders, self.withdrawals),
          checks.validate_spend_continuation(
            wallet_datum,
            // The continuation may hold any amount of lovelace, and at most
            // what the input holds of every other asset.
            assets.add(
              own_input.output.value,
              assets.ada_policy_id,
              assets.ada_asset_name,
              max_lovelace,
            ),
            own_input.output.address,
            own_hash,
            wallet_token_name,
            self,
          ),
        }
      Deposit { out_ix } ->
        checks.validate_deposit(out_ix, own_ref, wallet_token_name, self)
      Close -> checks.validate_close(admin, own_ref, self)
      UpdatePermissions { .. } -> False
    }
  }

  mint(redeemer: MintRedeemer, own_policy: PolicyId, self: Transaction) {
    when redeemer is {
      Mint { out_ix } ->
        validate_mint(
          seed_utxo,
          out_ix,
          own_policy,
          wallet_token_name,
          admin,
          self,
        )
      Burn -> validate_burn(own_policy, self)
    }
  }

  else(_) {
    fail
  }
}

// ----------------------------------------------------------------- tests
// The handlers run with their parameters applied, the way the ledger calls
// them. The library's own tests cover the predicates in depth; these cover
// what this fork changes and the paths an account relies on.

const t_seed =
  OutputReference {
    transaction_id: #"1111111111111111111111111111111111111111111111111111111111111111",
    output_index: 0,
  }

const t_wallet_ref =
  OutputReference {
    transaction_id: #"2222222222222222222222222222222222222222222222222222222222222222",
    output_index: 0,
  }

/// The account's own script hash (its policy and payment credential).
const t_wallet = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

/// The `allowances` rule and the deposit rule of this account.
const t_rule = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const t_deposit_rule =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const t_tusd = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const t_admin = #"00000000000000000000000000000000000000000000000000000001"

const t_stranger = #"00000000000000000000000000000000000000000000000000000009"

const t_nft = "allowance"

fn t_datum(table: Data) -> WalletDatum {
  let none: Data = 0
  WalletDatum {
    spenders: [Pair(t_rule, table)],
    depositors: [Pair(t_deposit_rule, none)],
  }
}

fn t_output(lovelace: Int, tusd: Int, datum: WalletDatum) -> Output {
  Output {
    address: from_script(t_wallet),
    value: assets.from_lovelace(lovelace)
      |> assets.add(t_wallet, t_nft, 1)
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
  account.spend(
    t_seed,
    t_nft,
    VerificationKey(t_admin),
    Some(datum),
    redeemer,
    t_wallet_ref,
    self,
  )
}

/// A spend that takes 10 tUSD out, with `withdrawals` invoked.
fn t_payout(withdrawals: Pairs<Credential, Int>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [t_input(3_000_000, 30, t_datum(0))],
    outputs: [t_output(3_000_000, 20, t_datum(1))],
    withdrawals,
  }
}

test spend_with_the_rule_invoked_accepted() {
  // The rule ran (its withdrawal is there) and the wallet continues with the
  // same rules and less value. Whether the payout is allowed is the rule's
  // decision, tested in `allowance/table`.
  t_spend(t_datum(0), Spend, t_payout([Pair(Script(t_rule), 0)]))
}

test spend_without_the_rule_rejected() {
  !t_spend(t_datum(0), Spend, t_payout([]))
}

test spend_with_another_script_invoked_rejected() {
  !t_spend(t_datum(0), Spend, t_payout([Pair(Script(t_deposit_rule), 0)]))
}

test spend_signed_by_the_admin_without_the_rule_rejected() {
  // Not even the owner's signature replaces the rules: there is no key floor.
  !t_spend(
    t_datum(0),
    Spend,
    Transaction { ..t_payout([]), extra_signatories: [t_admin] },
  )
}

test spend_of_a_wallet_without_rules_rejected() {
  // With no spender rule nothing would guard the funds: such a wallet can
  // only be closed by its admin.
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
      ..t_payout([Pair(Script(t_rule), 0)]),
      outputs: [t_output(3_000_000, 20, stripped)],
    },
  )
}

test spend_that_swaps_the_rule_rejected() {
  let none: Data = 0
  let swapped = WalletDatum {
    ..t_datum(0),
    spenders: [Pair(t_deposit_rule, none)],
  }
  !t_spend(
    t_datum(0),
    Spend,
    Transaction {
      ..t_payout([Pair(Script(t_rule), 0)]),
      outputs: [t_output(3_000_000, 20, swapped)],
    },
  )
}

test spend_that_changes_the_deposit_rules_rejected() {
  let changed = WalletDatum { ..t_datum(1), depositors: [] }
  !t_spend(
    t_datum(0),
    Spend,
    Transaction {
      ..t_payout([Pair(Script(t_rule), 0)]),
      outputs: [t_output(3_000_000, 20, changed)],
    },
  )
}

test spend_that_adds_tokens_rejected() {
  // Token additions go through `Deposit`, where the deposit rules run.
  !t_spend(
    t_datum(0),
    Spend,
    Transaction {
      ..t_payout([Pair(Script(t_rule), 0)]),
      outputs: [t_output(3_000_000, 31, t_datum(1))],
    },
  )
}

test spend_that_adds_lovelace_accepted() {
  // The table grew by a row, so the wallet UTxO needs more lovelace.
  t_spend(
    t_datum(0),
    Spend,
    Transaction {
      ..t_payout([Pair(Script(t_rule), 0)]),
      outputs: [t_output(4_000_000, 30, t_datum(1))],
    },
  )
}

test spend_that_adds_another_token_rejected() {
  let junk = Output {
    ..t_output(3_000_000, 20, t_datum(1)),
    value: assets.from_lovelace(3_000_000)
      |> assets.add(t_wallet, t_nft, 1)
      |> assets.add(t_tusd, "tUSD", 20)
      |> assets.add(t_tusd, "junk", 1),
  }
  !t_spend(
    t_datum(0),
    Spend,
    Transaction { ..t_payout([Pair(Script(t_rule), 0)]), outputs: [junk] },
  )
}

test spend_that_moves_the_wallet_rejected() {
  let moved = Output {
    ..t_output(3_000_000, 20, t_datum(1)),
    address: address.with_delegation_key(from_script(t_wallet), t_stranger),
  }
  !t_spend(
    t_datum(0),
    Spend,
    Transaction { ..t_payout([Pair(Script(t_rule), 0)]), outputs: [moved] },
  )
}

test spend_of_a_utxo_without_the_nft_rejected() fail {
  // Anyone can send a UTxO to the wallet address; without the NFT it is not
  // the account and nothing can spend it.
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
    Transaction {
      ..placeholder,
      inputs: [fake],
      withdrawals: [Pair(Script(t_rule), 0)],
    },
  )
}

test update_permissions_refused_even_for_the_admin() {
  !t_spend(
    t_datum(0),
    UpdatePermissions { out_ix: 0 },
    Transaction {
      ..placeholder,
      inputs: [t_input(3_000_000, 30, t_datum(0))],
      outputs: [t_output(3_000_000, 30, t_datum(0))],
      extra_signatories: [t_admin],
    },
  )
}

/// A deposit that takes the wallet from 30 to `after` tUSD.
fn t_deposit(after: Int, withdrawals: Pairs<Credential, Int>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [t_input(3_000_000, 30, t_datum(0))],
    outputs: [t_output(3_000_000, after, t_datum(0))],
    withdrawals,
  }
}

test deposit_with_the_deposit_rule_accepted() {
  // Anyone may add funds, as long as the deposit rule approves.
  t_spend(
    t_datum(0),
    Deposit { out_ix: 0 },
    t_deposit(40, [Pair(Script(t_deposit_rule), 0)]),
  )
}

test deposit_without_the_deposit_rule_rejected() {
  !t_spend(t_datum(0), Deposit { out_ix: 0 }, t_deposit(40, []))
}

test deposit_that_takes_funds_rejected() {
  !t_spend(
    t_datum(0),
    Deposit { out_ix: 0 },
    t_deposit(29, [Pair(Script(t_deposit_rule), 0)]),
  )
}

test deposit_that_rewrites_the_table_rejected() {
  // A deposit must keep the spender rules and their data exactly as they are.
  !t_spend(
    t_datum(0),
    Deposit { out_ix: 0 },
    Transaction {
      ..t_deposit(40, [Pair(Script(t_deposit_rule), 0)]),
      outputs: [t_output(3_000_000, 40, t_datum(1))],
    },
  )
}

fn t_unregister(hash: ByteArray) -> Certificate {
  UnregisterCredential { credential: Script(hash), refund: Never }
}

/// Close: the NFT is burned and both rules are unregistered.
fn t_close(signers: List<ByteArray>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [t_input(3_000_000, 30, t_datum(0))],
    mint: assets.from_asset(t_wallet, t_nft, -1),
    certificates: [t_unregister(t_rule), t_unregister(t_deposit_rule)],
    extra_signatories: signers,
  }
}

test close_by_the_admin_accepted() {
  t_spend(t_datum(0), Close, t_close([t_admin]))
}

test close_by_someone_else_rejected() {
  !t_spend(t_datum(0), Close, t_close([t_stranger]))
}

test close_without_burning_the_nft_rejected() fail {
  t_spend(
    t_datum(0),
    Close,
    Transaction { ..t_close([t_admin]), mint: assets.zero },
  )
}

test close_that_leaves_a_rule_registered_rejected() {
  !t_spend(
    t_datum(0),
    Close,
    Transaction { ..t_close([t_admin]), certificates: [t_unregister(t_rule)] },
  )
}

fn t_register(hash: ByteArray) -> Certificate {
  RegisterCredential { credential: Script(hash), deposit: Never }
}

/// Create the account: the seed is spent, the NFT is minted into a wallet
/// output whose rules are published in the same transaction.
fn t_create(signers: List<ByteArray>) -> Transaction {
  let void: Data = Void
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: t_seed,
        output: Output {
          address: address.from_verification_key(t_admin),
          value: assets.from_lovelace(50_000_000),
          datum: NoDatum,
          reference_script: None,
        },
      },
    ],
    outputs: [t_output(3_000_000, 30, t_datum(0))],
    mint: assets.from_asset(t_wallet, t_nft, 1),
    certificates: [t_register(t_rule), t_register(t_deposit_rule)],
    redeemers: [
      Pair(Publish { at: 0, certificate: t_register(t_rule) }, void),
      Pair(Publish { at: 1, certificate: t_register(t_deposit_rule) }, void),
    ],
    extra_signatories: signers,
  }
}

fn t_mint(redeemer: MintRedeemer, self: Transaction) -> Bool {
  account.mint(
    t_seed,
    t_nft,
    VerificationKey(t_admin),
    redeemer,
    t_wallet,
    self,
  )
}

test create_by_the_admin_accepted() {
  t_mint(Mint { out_ix: 0 }, t_create([t_admin]))
}

test create_without_the_admin_rejected() {
  !t_mint(Mint { out_ix: 0 }, t_create([t_stranger]))
}

test create_without_spending_the_seed_rejected() fail {
  // The seed makes the NFT one-shot: no second account under this policy.
  t_mint(Mint { out_ix: 0 }, Transaction { ..t_create([t_admin]), inputs: [] })
}

test create_with_an_unpublished_rule_rejected() {
  // A rule that is listed but not registered here never ran its `publish`
  // check, so its first table was never validated.
  let void: Data = Void
  !t_mint(
    Mint { out_ix: 0 },
    Transaction {
      ..t_create([t_admin]),
      certificates: [t_register(t_deposit_rule)],
      redeemers: [
        Pair(Publish { at: 0, certificate: t_register(t_deposit_rule) }, void),
      ],
    },
  )
}

test create_minting_two_nfts_rejected() {
  !t_mint(
    Mint { out_ix: 0 },
    Transaction {
      ..t_create([t_admin]),
      mint: assets.from_asset(t_wallet, t_nft, 2),
    },
  )
}

test burn_of_one_nft_accepted() {
  t_mint(Burn, t_close([t_admin]))
}
