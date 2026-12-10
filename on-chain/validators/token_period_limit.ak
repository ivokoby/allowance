//// Validator for the `token_period_limit` smart wallet spender script: the
//// wallet may pay out at most `max_spend` units of the token
//// `(policy_id, asset_name)` per `interval` ms, counted from `anchor`, and
//// nothing else. See `lib/allowance/token_period_limit_logic.ak` for the rules.
////
//// Same shape as contracts-library's `lovelace_spending_period_limit`
//// reference validator (Apache-2.0), with three extra parameters.

use allowance/token_period_limit_logic.{
  initial_state_valid, params_valid, validate_withdraw,
}
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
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
  /// Registering the script's stake credential requires usable parameters and
  /// the initial state `{ period: 0, acc_spend: 0 }` in the new wallet datum.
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
        params_valid(interval, max_spend, anchor) && initial_state_valid(d)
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
