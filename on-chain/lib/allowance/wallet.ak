//// The checks of the Allowance account validator that differ from the
//// reference smart wallet of contracts-library (v0.2.0, Apache-2.0). They
//// are written against the same `WalletDatum`, so the library's delegated
//// spender and depositor scripts model stays as it is.

use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use cardano/address.{Address, Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{InlineDatum, Output, Transaction}
use contracts_library/smart_wallet/checks
use contracts_library/smart_wallet/types.{WalletDatum}

/// The transaction spends exactly one UTxO held by `own`.
///
/// Every account lives at the same script and carries the same NFT name, and
/// its rules run once per transaction whatever the number of inputs. With two
/// accounts in one transaction, one run of a rule could stand for both and
/// one continuing output could be claimed by both. One account per
/// transaction rules all of that out.
pub fn single_input(self: Transaction, own: Credential) -> Bool {
  when
    list.filter(
      self.inputs,
      fn(input) { input.output.address.payment_credential == own },
    )
  is {
    [_] -> True
    _ -> False
  }
}

/// Spend check: the account continues in the transaction's only output at
/// its script, at the same address, with its NFT, no reference script, the
/// same depositors and the same spender scripts. Spender `Data` may change:
/// each spender script validates its own transition.
///
/// Unlike the reference `validate_spend_continuation`, this does not limit
/// the continuation's value. What may leave or enter on a spend is decided by
/// the spender scripts, which all run (`withdrawals_invoked`): the
/// `allowances` rule lets a charge move exactly its amount, and lets the
/// owner move anything.
pub fn continuation(
  old_datum: WalletDatum,
  old_address: Address,
  own_policy: PolicyId,
  wallet_token_name: AssetName,
  self: Transaction,
) -> Bool {
  when
    list.filter(
      self.outputs,
      fn(output) { output.address.payment_credential == Script(own_policy) },
    )
  is {
    [output] -> {
      expect InlineDatum(raw) = output.datum
      expect new_datum: WalletDatum = raw
      and {
        assets.has_nft(output.value, own_policy, wallet_token_name),
        output.address == old_address,
        output.reference_script == None,
        new_datum.depositors == old_datum.depositors,
        pairs.keys(new_datum.spenders) == pairs.keys(old_datum.spenders),
      }
    }
    _ -> False
  }
}

/// Exactly one token is burned under `own_policy`, and none is minted.
pub fn burned(self: Transaction, own_policy: PolicyId) -> Bool {
  when self.mint |> assets.tokens(own_policy) |> dict.to_pairs() is {
    [Pair(_, quantity)] -> quantity == -1
    _ -> False
  }
}

/// Mint check: one account is created.
///
/// - Exactly one NFT is minted, into the transaction's only output at this
///   script, with an inline `WalletDatum` and no reference script.
/// - The transaction spends no account: creation never mixes with a spend.
/// - The new account has at least one spender script, and every spender and
///   depositor script it lists runs in this transaction (as a withdrawal),
///   so each one validates the state it starts with.
///
/// The reference `validate_mint` is one-shot (one policy, one wallet) and
/// requires every listed script to be registered in the same transaction,
/// which costs each wallet two stake deposits. Here the policy is shared: the
/// NFT proves a UTxO was created through this check, and the scripts are
/// registered once for everyone.
pub fn validate_creation(
  own_policy: PolicyId,
  wallet_token_name: AssetName,
  self: Transaction,
) -> Bool {
  let own = Script(own_policy)
  let minted_one = when
    self.mint |> assets.tokens(own_policy) |> dict.to_pairs()
  is {
    [Pair(name, quantity)] -> name == wallet_token_name && quantity == 1
    _ -> False
  }
  let spends_none = !list.any(
    self.inputs,
    fn(input) { input.output.address.payment_credential == own },
  )
  when
    list.filter(
      self.outputs,
      fn(output) { output.address.payment_credential == own },
    )
  is {
    [Output { value, datum: InlineDatum(raw), reference_script: None, .. }] -> {
      expect WalletDatum { spenders, depositors } = raw
      and {
        minted_one,
        spends_none,
        assets.has_nft(value, own_policy, wallet_token_name),
        !list.is_empty(spenders),
        checks.keys_unique(spenders),
        checks.keys_unique(depositors),
        checks.withdrawals_invoked(spenders, self.withdrawals),
        checks.withdrawals_invoked(depositors, self.withdrawals),
      }
    }
    _ -> False
  }
}
