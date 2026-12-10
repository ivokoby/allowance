use aiken/interval.{Interval}
use allowance/table.{
  Allowance, Key, Members, Receipt, Spender, allowance_fresh, anchor_recent,
  initial_table_valid, max_allowances, max_anchor_lag, period_end,
  settings_token_name, table_valid, validate_charge, validate_manage,
}
use cardano/address.{Address, Script, VerificationKey, from_script}
use cardano/assets.{Assets}
use cardano/transaction.{
  Datum, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  placeholder,
}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use contracts_library/smart_wallet/types.{WalletConfig, WalletDatum}

// ---------------------------------------------------------------- fixtures

const own_hash = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const wallet_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const tusd_policy = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const tusd_name = "tUSD"

const other_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const settings_policy =
  #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

/// The account's owner.
const owner_key = #"00000000000000000000000000000000000000000000000000000001"

/// The merchant's charging key (hot) and the key behind its payout address
/// (cold): two different keys.
const merchant_key = #"00000000000000000000000000000000000000000000000000000002"

const payout_key = #"00000000000000000000000000000000000000000000000000000003"

/// A second spender with its own row: an AI agent and its provider.
const agent_key = #"00000000000000000000000000000000000000000000000000000004"

const provider_key = #"00000000000000000000000000000000000000000000000000000005"

const stranger_key = #"00000000000000000000000000000000000000000000000000000009"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

const wallet_token = "allowance"

/// Period length (ms). Small numbers keep the examples readable.
const interval_ms = 1_000

/// Budget per period, in tUSD units.
const max_spend = 100

/// Start of the row. Deliberately NOT a multiple of `interval_ms`, so the
/// anchored periods are [10_500, 11_500), [11_500, 12_500), ...
const anchor = 10_500

/// Lovelace kept in the wallet UTxO (min-UTxO); must never decrease on a charge.
const ada = 5_000_000

fn payout() -> Address {
  address.from_verification_key(payout_key)
}

fn provider() -> Address {
  address.from_verification_key(provider_key)
}

/// The merchant's row with the given state.
fn row(period: Int, acc_spend: Int) -> Allowance {
  Allowance {
    label: "pro",
    spender: Key { hash: merchant_key },
    recipient: payout(),
    policy_id: tusd_policy,
    asset_name: tusd_name,
    max_spend,
    interval: interval_ms,
    anchor,
    period,
    acc_spend,
  }
}

/// The agent's row: a bigger budget, another recipient.
fn agent_row(period: Int, acc_spend: Int) -> Allowance {
  Allowance {
    ..row(period, acc_spend),
    label: "agent",
    spender: Key { hash: agent_key },
    recipient: provider(),
    max_spend: 500,
  }
}

fn nft() -> Assets {
  assets.from_asset(wallet_policy, wallet_token, 1)
}

fn tusd(amount: Int) -> Assets {
  assets.from_asset(tusd_policy, tusd_name, amount)
}

/// Wallet funds: `lovelace` plus `amount` tUSD.
fn funds(lovelace: Int, amount: Int) -> Assets {
  assets.merge(assets.from_lovelace(lovelace), tusd(amount))
}

fn datum_with(spenders: Pairs<ByteArray, Data>) -> Datum {
  InlineDatum(WalletDatum { spenders, depositors: [] })
}

fn table_data(table: List<Allowance>) -> Data {
  let d: Data = table
  d
}

/// The NFT-bearing wallet UTxO holding `value` and `table`.
fn wallet_output(value: Assets, table: List<Allowance>) -> Output {
  Output {
    address: from_script(wallet_policy),
    value: assets.merge(value, nft()),
    datum: datum_with([Pair(own_hash, table_data(table))]),
    reference_script: None,
  }
}

fn wallet_input(value: Assets, table: List<Allowance>) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: tx_id, output_index: 0 },
    output: wallet_output(value, table),
  }
}

/// A payment of `amount` tUSD to `recipient`, tagged with the receipt of row
/// `label` for the period ending at `period`.
fn payment(
  recipient: Address,
  amount: Int,
  label: ByteArray,
  period: Int,
) -> Output {
  Output {
    address: recipient,
    value: funds(1_200_000, amount),
    datum: InlineDatum(Receipt { wallet: wallet_policy, label, period }),
    reference_script: None,
  }
}

/// A transaction that spends the wallet (`before` tUSD, table `current`) and
/// produces `outputs`, signed by `signers`.
fn tx(
  before: Int,
  current: List<Allowance>,
  outputs: List<Output>,
  validity_range: Interval,
  signers: List<ByteArray>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [wallet_input(funds(ada, before), current)],
    outputs,
    validity_range,
    extra_signatories: signers,
  }
}

fn check(t: Transaction, index: Int) -> Bool {
  validate_charge(t, Script(wallet_policy), wallet_token, own_hash, index)
}

/// An honest charge of the merchant's row at instant `at`: the wallet goes
/// from `before` to `after` tUSD, the difference is paid to the payout address
/// with the right receipt, and the row goes from `current` to `next`.
fn charge(
  at: Int,
  before: Int,
  after: Int,
  current: Allowance,
  next: Allowance,
) -> Bool {
  charge_between(at, at, before, after, current, next)
}

/// Same as `charge`, but over the validity range `[lower, upper]`.
fn charge_between(
  lower: Int,
  upper: Int,
  before: Int,
  after: Int,
  current: Allowance,
  next: Allowance,
) -> Bool {
  check(
    tx(
      before,
      [current],
      [
        wallet_output(funds(ada, after), [next]),
        payment(payout(), before - after, "pro", next.period),
      ],
      interval.between(lower, upper),
      [merchant_key],
    ),
    0,
  )
}

// ------------------------------------------------------- anchored periods

test periods_start_at_the_anchor() {
  and {
    period_end(10_500, anchor, interval_ms) == 11_500,
    period_end(11_499, anchor, interval_ms) == 11_500,
    period_end(11_500, anchor, interval_ms) == 12_500,
    period_end(15_600, anchor, interval_ms) == 16_500,
  }
}

// -------------------------------------------------------------- happy path

test first_charge_at_the_start() {
  charge(10_500, 1_000, 900, row(0, 0), row(11_500, 100))
}

test partial_charges_add_up_to_the_cap() {
  // 60 already charged + 40 now = 100 <= 100.
  charge(11_000, 940, 900, row(11_500, 60), row(11_500, 100))
}

test next_period_resets_the_budget() {
  charge(11_500, 900, 800, row(11_500, 100), row(12_500, 100))
}

test validity_range_inside_one_period_accepted() {
  charge_between(11_000, 11_499, 900, 800, row(0, 0), row(11_500, 100))
}

test after_missed_periods_one_budget_only() {
  // Nothing was charged for several periods; a late charge still gets one
  // period's budget.
  charge(15_600, 900, 800, row(11_500, 100), row(16_500, 100))
}

test paying_more_than_the_outflow_accepted() {
  // The spender may add tokens of its own to the payment.
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        wallet_output(funds(ada, 900), [row(11_500, 100)]),
        payment(payout(), 150, "pro", 11_500),
      ],
      interval.between(10_600, 10_600),
      [merchant_key],
    ),
    0,
  )
}

// ----------------------------------------- attacks: charging too much / early

test over_cap_in_one_charge_rejected() fail {
  charge(10_600, 1_000, 899, row(0, 0), row(11_500, 101))
}

test second_charge_in_same_period_rejected() fail {
  charge(11_000, 900, 899, row(11_500, 100), row(11_500, 101))
}

test missed_periods_cannot_be_collected_at_once() fail {
  // Three periods skipped: still only 100, not 300.
  charge(15_600, 900, 600, row(11_500, 100), row(16_500, 300))
}

test grid_boundary_does_not_reset_the_budget() fail {
  // 11_000 is a multiple of the interval: with fixed grid periods it would
  // start a fresh period half a period after the row was added. Anchored
  // periods keep 10_600 and 11_000 in the same period, so the second charge
  // fails.
  charge(11_000, 900, 800, row(11_500, 100), row(11_500, 200))
}

test charge_before_anchor_rejected() fail {
  charge(10_400, 1_000, 900, row(0, 0), row(10_500, 100))
}

test zero_charge_rejected() fail {
  // A charge that moves nothing would only advance the period.
  charge(12_000, 900, 900, row(11_500, 100), row(12_500, 0))
}

// ------------------------------------------------- attacks: validity range

test validity_range_crossing_period_end_rejected() fail {
  // [11_400, 11_600] straddles the end of the first period.
  charge_between(11_400, 11_600, 1_000, 900, row(0, 0), row(11_500, 100))
}

test unbounded_validity_range_rejected() fail {
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        wallet_output(funds(ada, 900), [row(11_500, 100)]),
        payment(payout(), 100, "pro", 11_500),
      ],
      interval.after(10_600),
      [merchant_key],
    ),
    0,
  )
}

test backdated_charge_rejected() fail {
  // The row was already charged for the period ending at 12_500; a
  // transaction dated in the previous period cannot charge it again.
  charge(11_000, 900, 800, row(12_500, 100), row(11_500, 100))
}

// ------------------------------------------------ attacks: forged state

test understated_spend_in_new_state_rejected() fail {
  // 60 + 40 = 100, but the spender writes 0 to charge again later.
  charge(11_000, 940, 900, row(11_500, 60), row(11_500, 0))
}

test wrong_period_in_new_state_rejected() fail {
  // Writes the next period's end to make a second charge look like a new
  // period.
  charge(10_600, 1_000, 900, row(0, 0), row(12_500, 100))
}

test missing_table_in_output_rejected() fail {
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        Output {
          ..wallet_output(funds(ada, 900), [row(11_500, 100)]),
          datum: datum_with([]),
        },
        payment(payout(), 100, "pro", 11_500),
      ],
      interval.between(10_600, 10_600),
      [merchant_key],
    ),
    0,
  )
}

test raising_the_budget_while_charging_rejected() fail {
  // The spender rewrites its own row with a bigger budget.
  charge(
    10_600,
    1_000,
    900,
    row(0, 0),
    Allowance { ..row(11_500, 100), max_spend: 1_000_000 },
  )
}

test changing_the_recipient_while_charging_rejected() fail {
  charge(
    10_600,
    1_000,
    900,
    row(0, 0),
    Allowance { ..row(11_500, 100), recipient: provider() },
  )
}

// ---------------------------------------------- attacks: other assets leave

test lovelace_outflow_rejected() fail {
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        wallet_output(funds(ada - 1_000_000, 900), [row(11_500, 100)]),
        payment(payout(), 100, "pro", 11_500),
      ],
      interval.between(10_600, 10_600),
      [merchant_key],
    ),
    0,
  )
}

test other_token_outflow_rejected() fail {
  let before = assets.merge(
    funds(ada, 1_000),
    assets.from_asset(other_policy, "X", 10),
  )
  check(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(before, [row(0, 0)])],
      outputs: [
        wallet_output(funds(ada, 900), [row(11_500, 100)]),
        payment(payout(), 100, "pro", 11_500),
      ],
      validity_range: interval.between(10_600, 10_600),
      extra_signatories: [merchant_key],
    },
    0,
  )
}

test decoy_output_without_nft_counts_as_outflow() fail {
  // 200 tUSD moved to an output at the wallet address that does not carry the
  // wallet NFT: it is not wallet money any more, so it counts as spent.
  let decoy = Output {
    address: from_script(wallet_policy),
    value: funds(2_000_000, 200),
    datum: datum_with([Pair(own_hash, table_data([row(11_500, 0)]))]),
    reference_script: None,
  }
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        wallet_output(funds(ada, 800), [row(11_500, 200)]),
        decoy,
        payment(payout(), 200, "pro", 11_500),
      ],
      interval.between(10_600, 10_600),
      [merchant_key],
    ),
    0,
  )
}

test token_inflow_in_spend_rejected() fail {
  // A negative outflow must not lower the amount charged in the period.
  check(
    tx(
      900,
      [row(11_500, 100)],
      [wallet_output(funds(ada, 1_000), [row(11_500, 0)])],
      interval.between(11_000, 11_000),
      [merchant_key],
    ),
    0,
  )
}

// ------------------------------------------- attacks: who signs, who is paid

test charge_without_the_spender_signature_rejected() fail {
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        wallet_output(funds(ada, 900), [row(11_500, 100)]),
        payment(payout(), 100, "pro", 11_500),
      ],
      interval.between(10_600, 10_600),
      [stranger_key],
    ),
    0,
  )
}

test charge_signed_by_the_owner_alone_rejected() fail {
  // `Charge` is the spender's action; the owner uses `Manage`.
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        wallet_output(funds(ada, 900), [row(11_500, 100)]),
        payment(payout(), 100, "pro", 11_500),
      ],
      interval.between(10_600, 10_600),
      [owner_key],
    ),
    0,
  )
}

test payment_to_another_address_rejected() fail {
  // A stolen charging key pays itself instead of the row's recipient.
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        wallet_output(funds(ada, 900), [row(11_500, 100)]),
        payment(address.from_verification_key(merchant_key), 100, "pro", 11_500),
      ],
      interval.between(10_600, 10_600),
      [merchant_key],
    ),
    0,
  )
}

test payment_short_of_the_outflow_rejected() fail {
  // 100 leave the account but only 60 reach the recipient.
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        wallet_output(funds(ada, 900), [row(11_500, 100)]),
        payment(payout(), 60, "pro", 11_500),
        payment(address.from_verification_key(merchant_key), 40, "pro", 11_500),
      ],
      interval.between(10_600, 10_600),
      [merchant_key],
    ),
    0,
  )
}

test payment_without_a_receipt_rejected() fail {
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        wallet_output(funds(ada, 900), [row(11_500, 100)]),
        Output { ..payment(payout(), 100, "pro", 11_500), datum: NoDatum },
      ],
      interval.between(10_600, 10_600),
      [merchant_key],
    ),
    0,
  )
}

test payment_with_another_accounts_receipt_rejected() fail {
  // One output cannot count as the payment of two accounts: the receipt
  // names the account it pays for.
  let foreign = Output {
    ..payment(payout(), 100, "pro", 11_500),
    datum: InlineDatum(
      Receipt { wallet: other_policy, label: "pro", period: 11_500 },
    ),
  }
  check(
    tx(
      1_000,
      [row(0, 0)],
      [wallet_output(funds(ada, 900), [row(11_500, 100)]), foreign],
      interval.between(10_600, 10_600),
      [merchant_key],
    ),
    0,
  )
}

test payment_with_another_periods_receipt_rejected() fail {
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        wallet_output(funds(ada, 900), [row(11_500, 100)]),
        payment(payout(), 100, "pro", 12_500),
      ],
      interval.between(10_600, 10_600),
      [merchant_key],
    ),
    0,
  )
}

// ------------------------------------------------------ several rows at once

test charging_one_row_leaves_the_others_alone() {
  // The agent pays its provider from the second row; the merchant's row is
  // not touched.
  check(
    tx(
      1_000,
      [row(11_500, 100), agent_row(0, 0)],
      [
        wallet_output(
          funds(ada, 700),
          [row(11_500, 100), agent_row(11_500, 300)],
        ),
        payment(provider(), 300, "agent", 11_500),
      ],
      interval.between(10_600, 10_600),
      [agent_key],
    ),
    1,
  )
}

test each_row_has_its_own_budget() {
  // The merchant already used its 100; the agent still has its 500.
  check(
    tx(
      1_000,
      [row(11_500, 100), agent_row(11_500, 200)],
      [
        wallet_output(
          funds(ada, 700),
          [row(11_500, 100), agent_row(11_500, 500)],
        ),
        payment(provider(), 300, "agent", 11_500),
      ],
      interval.between(11_000, 11_000),
      [agent_key],
    ),
    1,
  )
}

test spender_cannot_use_another_rows_budget() fail {
  // The merchant signs, but names the agent's row to get its bigger budget.
  check(
    tx(
      1_000,
      [row(11_500, 100), agent_row(0, 0)],
      [
        wallet_output(
          funds(ada, 700),
          [row(11_500, 100), agent_row(11_500, 300)],
        ),
        payment(provider(), 300, "agent", 11_500),
      ],
      interval.between(10_600, 10_600),
      [merchant_key],
    ),
    1,
  )
}

test spender_cannot_reset_another_row() fail {
  // While charging its own row, the agent wipes what the merchant's row has
  // already spent.
  check(
    tx(
      1_000,
      [row(11_500, 100), agent_row(0, 0)],
      [
        wallet_output(funds(ada, 700), [row(0, 0), agent_row(11_500, 300)]),
        payment(provider(), 300, "agent", 11_500),
      ],
      interval.between(10_600, 10_600),
      [agent_key],
    ),
    1,
  )
}

test spender_cannot_remove_another_row() fail {
  check(
    tx(
      1_000,
      [row(11_500, 100), agent_row(0, 0)],
      [
        wallet_output(funds(ada, 700), [agent_row(11_500, 300)]),
        payment(provider(), 300, "agent", 11_500),
      ],
      interval.between(10_600, 10_600),
      [agent_key],
    ),
    1,
  )
}

test spender_cannot_add_a_row() fail {
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        wallet_output(funds(ada, 900), [row(11_500, 100), agent_row(0, 0)]),
        payment(payout(), 100, "pro", 11_500),
      ],
      interval.between(10_600, 10_600),
      [merchant_key],
    ),
    0,
  )
}

test charge_of_a_missing_row_rejected() fail {
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        wallet_output(funds(ada, 900), [row(11_500, 100)]),
        payment(payout(), 100, "pro", 11_500),
      ],
      interval.between(10_600, 10_600),
      [merchant_key],
    ),
    1,
  )
}

test charge_with_a_negative_index_rejected() fail {
  check(
    tx(
      1_000,
      [row(0, 0)],
      [
        wallet_output(funds(ada, 900), [row(11_500, 100)]),
        payment(payout(), 100, "pro", 11_500),
      ],
      interval.between(10_600, 10_600),
      [merchant_key],
    ),
    -1,
  )
}

// ------------------------------- a merchant's charging keys live in Settings

fn members_row(period: Int, acc_spend: Int) -> Allowance {
  Allowance { ..row(period, acc_spend), spender: Members { settings_policy } }
}

/// The merchant's Settings UTxO: `members` may charge, `threshold` must sign.
fn settings_input(members: List<ByteArray>, threshold: Int) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: tx_id, output_index: 7 },
    output: Output {
      address: from_script(settings_policy),
      value: assets.merge(
        assets.from_lovelace(2_000_000),
        assets.from_asset(settings_policy, settings_token_name, 1),
      ),
      datum: InlineDatum(
        SettingsDatum {
          current: WalletConfig { members, threshold },
          next: None,
          next_apply: None,
        },
      ),
      reference_script: None,
    },
  }
}

fn members_charge(
  settings: List<Input>,
  signers: List<ByteArray>,
) -> Transaction {
  Transaction {
    ..tx(
      1_000,
      [members_row(0, 0)],
      [
        wallet_output(funds(ada, 900), [members_row(11_500, 100)]),
        payment(payout(), 100, "pro", 11_500),
      ],
      interval.between(10_600, 10_600),
      signers,
    ),
    reference_inputs: settings,
  }
}

test member_of_the_merchants_settings_may_charge() {
  check(members_charge([settings_input([merchant_key], 1)], [merchant_key]), 0)
}

test rotated_out_key_may_not_charge() fail {
  // The merchant replaced its charging key: the old one no longer works, and
  // no account had to change.
  check(members_charge([settings_input([agent_key], 1)], [merchant_key]), 0)
}

test rotated_in_key_may_charge() {
  check(members_charge([settings_input([agent_key], 1)], [agent_key]), 0)
}

test two_of_three_needs_two_signatures() fail {
  check(
    members_charge(
      [settings_input([merchant_key, agent_key, provider_key], 2)],
      [merchant_key],
    ),
    0,
  )
}

test two_of_three_with_two_signatures_accepted() {
  check(
    members_charge(
      [settings_input([merchant_key, agent_key, provider_key], 2)],
      [merchant_key, provider_key],
    ),
    0,
  )
}

test members_charge_without_the_settings_input_rejected() fail {
  check(members_charge([], [merchant_key]), 0)
}

// ----------------------------------------------- new rows (owner, creation)

fn at_anchor() -> Interval {
  interval.between(anchor, anchor + 120_000)
}

test fresh_row_accepted() {
  allowance_fresh(row(0, 0), at_anchor())
}

test fresh_row_with_future_anchor_accepted() {
  // A free trial: the first period starts one day later.
  allowance_fresh(
    Allowance { ..row(0, 0), anchor: anchor + 86_400_000 },
    at_anchor(),
  )
}

test fresh_row_with_spent_state_rejected() {
  !allowance_fresh(row(0, 5), at_anchor())
}

test fresh_row_with_period_rejected() {
  !allowance_fresh(row(11_500, 0), at_anchor())
}

test fresh_row_with_zero_interval_rejected() {
  !allowance_fresh(Allowance { ..row(0, 0), interval: 0 }, at_anchor())
}

test fresh_row_with_zero_budget_rejected() {
  !allowance_fresh(Allowance { ..row(0, 0), max_spend: 0 }, at_anchor())
}

test fresh_row_with_negative_anchor_rejected() {
  !allowance_fresh(
    Allowance { ..row(0, 0), anchor: -1 },
    interval.between(0, 1_000),
  )
}

test fresh_row_with_long_label_rejected() {
  !allowance_fresh(
    Allowance {
      ..row(0, 0),
      label: "a label that is longer than thirty-two bytes",
    },
    at_anchor(),
  )
}

test anchor_recent_at_the_limit_accepted() {
  // The transaction expires exactly 10 minutes after the start.
  anchor_recent(interval.between(anchor, anchor + max_anchor_lag), anchor)
}

test anchor_recent_backdated_rejected() {
  // The transaction may still be valid 1 ms past the allowed lag.
  !anchor_recent(interval.between(anchor, anchor + max_anchor_lag + 1), anchor)
}

test anchor_recent_without_upper_bound_rejected() {
  !anchor_recent(interval.after(anchor), anchor)
}

test anchor_recent_far_past_anchor_rejected() {
  // An anchor one day before the transaction would allow two charges in a row.
  let now = anchor + 86_400_000
  !anchor_recent(interval.between(now, now + 60_000), anchor)
}

test initial_table_may_be_empty() {
  initial_table_valid(table_data([]), interval.after(0))
}

test initial_table_with_fresh_rows_accepted() {
  initial_table_valid(table_data([row(0, 0), agent_row(0, 0)]), at_anchor())
}

test initial_table_with_a_backdated_row_rejected() {
  let old = Allowance { ..row(0, 0), anchor: anchor - 3_600_000 }
  !initial_table_valid(table_data([old]), at_anchor())
}

test initial_table_that_is_not_a_table_rejected() fail {
  let not_a_table: Data = 0
  initial_table_valid(not_a_table, at_anchor())
}

// ------------------------------------------------- the owner manages (table)

test owner_may_add_a_fresh_row() {
  table_valid(
    [row(11_500, 100)],
    [row(11_500, 100), agent_row(0, 0)],
    at_anchor(),
  )
}

test owner_may_remove_a_row() {
  // No new row: the validity range does not matter.
  table_valid(
    [row(11_500, 100), agent_row(0, 0)],
    [agent_row(0, 0)],
    interval.after(0),
  )
}

test owner_may_remove_every_row() {
  table_valid([row(11_500, 100)], [], interval.after(0))
}

test owner_cannot_add_a_backdated_row() {
  let old = Allowance { ..agent_row(0, 0), anchor: anchor - 3_600_000 }
  !table_valid([row(0, 0)], [row(0, 0), old], at_anchor())
}

test owner_cannot_add_a_row_with_history() {
  !table_valid([row(0, 0)], [row(0, 0), agent_row(11_500, 5)], at_anchor())
}

test editing_a_kept_row_makes_it_a_new_row() {
  // A changed budget is a new row: it needs a clean state and a recent
  // start, which this one (already charged) does not have.
  !table_valid(
    [row(11_500, 100)],
    [Allowance { ..row(11_500, 100), max_spend: 5 }],
    at_anchor(),
  )
}

fn many(n: Int) -> List<Allowance> {
  if n == 0 {
    []
  } else {
    [row(0, 0), ..many(n - 1)]
  }
}

test table_at_the_size_limit_accepted() {
  table_valid([], many(max_allowances), at_anchor())
}

test table_over_the_size_limit_rejected() {
  !table_valid([], many(max_allowances + 1), at_anchor())
}

// --------------------------------------------- the owner manages (the spend)

fn manage(t: Transaction) -> Bool {
  validate_manage(
    t,
    Script(wallet_policy),
    wallet_token,
    own_hash,
    VerificationKey(owner_key),
  )
}

test owner_adds_a_row() {
  manage(
    tx(
      1_000,
      [row(11_500, 100)],
      [wallet_output(funds(ada, 1_000), [row(11_500, 100), agent_row(0, 0)])],
      at_anchor(),
      [owner_key],
    ),
  )
}

test owner_withdraws_funds() {
  // The owner takes 400 tUSD and 1 ADA out; the table stays as it is.
  manage(
    tx(
      1_000,
      [row(11_500, 100)],
      [wallet_output(funds(ada - 1_000_000, 600), [row(11_500, 100)])],
      interval.after(0),
      [owner_key],
    ),
  )
}

test spender_cannot_manage() fail {
  manage(
    tx(
      1_000,
      [row(11_500, 100)],
      [wallet_output(funds(ada, 0), [row(11_500, 100)])],
      interval.after(0),
      [merchant_key],
    ),
  )
}

test nobody_cannot_manage() fail {
  manage(
    tx(
      1_000,
      [row(11_500, 100)],
      [wallet_output(funds(ada, 1_000), [])],
      interval.after(0),
      [],
    ),
  )
}

test owner_cannot_write_a_backdated_row() fail {
  let old = Allowance { ..agent_row(0, 0), anchor: anchor - 3_600_000 }
  manage(
    tx(
      1_000,
      [row(0, 0)],
      [wallet_output(funds(ada, 1_000), [row(0, 0), old])],
      at_anchor(),
      [owner_key],
    ),
  )
}

test spender_type_is_part_of_the_row() {
  // Two rows that differ only in who may charge are different rows.
  let a: Spender = Key { hash: merchant_key }
  let b: Spender = Members { settings_policy }
  a != b
}
