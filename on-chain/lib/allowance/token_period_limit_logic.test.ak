use aiken/interval.{Interval}
use allowance/token_period_limit_logic.{
  TokenPeriodState, anchor_recent, initial_state_valid, max_anchor_lag,
  params_valid, period_end, validate_withdraw,
}
use cardano/address.{Script, from_script}
use cardano/assets.{Assets}
use cardano/transaction.{
  Datum, InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/smart_wallet/types.{WalletDatum}

// ---------------------------------------------------------------- fixtures

const own_hash = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const wallet_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const tusd_policy = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const tusd_name = "tUSD"

const other_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

const wallet_token = "wallet"

/// Period length (ms). Small numbers keep the examples readable.
const interval_ms = 1_000

/// Price per period, in tUSD units.
const max_spend = 100

/// Subscription start. Deliberately NOT a multiple of `interval_ms`, so the
/// anchored periods are [10_500, 11_500), [11_500, 12_500), ...
const anchor = 10_500

/// Lovelace kept in the wallet UTxO (min-UTxO); must never decrease.
const ada = 5_000_000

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

fn state(period: Int, acc_spend: Int) -> TokenPeriodState {
  TokenPeriodState { period, acc_spend }
}

fn state_data(s: TokenPeriodState) -> Data {
  let d: Data = s
  d
}

fn datum_with(spenders: Pairs<ByteArray, Data>) -> Datum {
  InlineDatum(WalletDatum { spenders, depositors: [] })
}

/// The NFT-bearing wallet UTxO holding `value` and our state.
fn wallet_output(value: Assets, s: TokenPeriodState) -> Output {
  Output {
    address: from_script(wallet_policy),
    value: assets.merge(value, nft()),
    datum: datum_with([Pair(own_hash, state_data(s))]),
    reference_script: None,
  }
}

fn wallet_input(value: Assets, s: TokenPeriodState) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: tx_id, output_index: 0 },
    output: wallet_output(value, s),
  }
}

fn tx(
  before: Assets,
  outputs: List<Output>,
  validity_range: Interval,
  current: TokenPeriodState,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [wallet_input(before, current)],
    outputs,
    validity_range,
  }
}

fn check(t: Transaction) -> Bool {
  validate_withdraw(
    t,
    Script(wallet_policy),
    wallet_token,
    own_hash,
    tusd_policy,
    tusd_name,
    interval_ms,
    max_spend,
    anchor,
  )
}

/// A charge at instant `at`: the wallet goes from `before` to `after` tUSD
/// (lovelace unchanged) and its state from `current` to `next`.
fn charge(
  at: Int,
  before: Int,
  after: Int,
  current: TokenPeriodState,
  next: TokenPeriodState,
) -> Bool {
  check(
    tx(
      funds(ada, before),
      [wallet_output(funds(ada, after), next)],
      interval.between(at, at),
      current,
    ),
  )
}

/// Same as `charge`, but over the validity range `[lower, upper]`.
fn charge_between(
  lower: Int,
  upper: Int,
  before: Int,
  after: Int,
  current: TokenPeriodState,
  next: TokenPeriodState,
) -> Bool {
  check(
    tx(
      funds(ada, before),
      [wallet_output(funds(ada, after), next)],
      interval.between(lower, upper),
      current,
    ),
  )
}

// ---------------------------------------------------- initial state, params

test initial_state_zero_valid() {
  initial_state_valid(state_data(state(0, 0)))
}

test initial_state_with_spend_rejected() {
  !initial_state_valid(state_data(state(0, 1)))
}

test initial_state_with_period_rejected() {
  !initial_state_valid(state_data(state(11_500, 0)))
}

test params_valid_ok() {
  params_valid(interval_ms, max_spend, anchor)
}

test params_reject_zero_interval() {
  !params_valid(0, max_spend, anchor)
}

test params_reject_negative_budget() {
  !params_valid(interval_ms, -1, anchor)
}

test params_reject_negative_anchor() {
  !params_valid(interval_ms, max_spend, -1)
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

test first_charge_at_subscription_start() {
  charge(10_500, 1_000, 900, state(0, 0), state(11_500, 100))
}

test partial_charges_add_up_to_the_cap() {
  // 60 already charged + 40 now = 100 <= 100.
  charge(11_000, 940, 900, state(11_500, 60), state(11_500, 100))
}

test next_period_resets_the_budget() {
  charge(11_500, 900, 800, state(11_500, 100), state(12_500, 100))
}

test validity_range_inside_one_period_accepted() {
  charge_between(11_000, 11_499, 900, 800, state(0, 0), state(11_500, 100))
}

test zero_charge_only_moves_the_period() {
  charge(12_000, 900, 900, state(11_500, 100), state(12_500, 0))
}

test after_missed_periods_one_price_only() {
  // Nothing was charged for several periods; a late charge still gets one
  // period's budget.
  charge(15_600, 900, 800, state(11_500, 100), state(16_500, 100))
}

// ----------------------------------------- attacks: charging too much / early

test over_cap_in_one_charge_rejected() fail {
  charge(10_600, 1_000, 899, state(0, 0), state(11_500, 101))
}

test second_charge_in_same_period_rejected() fail {
  charge(11_000, 900, 899, state(11_500, 100), state(11_500, 101))
}

test missed_periods_cannot_be_collected_at_once() fail {
  // Three periods skipped: still only 100, not 300.
  charge(15_600, 900, 600, state(11_500, 100), state(16_500, 300))
}

test grid_boundary_does_not_reset_the_budget() fail {
  // 11_000 is a multiple of the interval: with fixed grid periods it would
  // start a fresh period half a period after subscribing. Anchored periods
  // keep 10_600 and 11_000 in the same period, so the second charge fails.
  charge(11_000, 900, 800, state(11_500, 100), state(11_500, 200))
}

test charge_before_anchor_rejected() fail {
  charge(10_400, 1_000, 900, state(0, 0), state(10_500, 100))
}

// ------------------------------------------------- attacks: validity range

test validity_range_crossing_period_end_rejected() fail {
  // [11_400, 11_600] straddles the end of the first period.
  charge_between(11_400, 11_600, 1_000, 900, state(0, 0), state(11_500, 100))
}

test unbounded_validity_range_rejected() fail {
  check(
    tx(
      funds(ada, 1_000),
      [wallet_output(funds(ada, 900), state(11_500, 100))],
      interval.after(10_600),
      state(0, 0),
    ),
  )
}

test backdated_charge_rejected() fail {
  // The wallet already charged the period ending at 12_500; a transaction
  // dated in the previous period cannot charge it again.
  charge(11_000, 900, 800, state(12_500, 100), state(11_500, 100))
}

// ------------------------------------------------ attacks: forged state

test understated_spend_in_new_state_rejected() fail {
  // 60 + 40 = 100, but the merchant writes 0 to charge again later.
  charge(11_000, 940, 900, state(11_500, 60), state(11_500, 0))
}

test wrong_period_in_new_state_rejected() fail {
  // Writes the next period's end to make a second charge look like a new
  // period.
  charge(10_600, 1_000, 900, state(0, 0), state(12_500, 100))
}

test missing_state_in_output_rejected() fail {
  check(
    tx(
      funds(ada, 1_000),
      [
        Output {
          ..wallet_output(funds(ada, 900), state(11_500, 100)),
          datum: datum_with([]),
        },
      ],
      interval.between(10_600, 10_600),
      state(0, 0),
    ),
  )
}

// ---------------------------------------------- attacks: other assets leave

test lovelace_outflow_rejected() fail {
  check(
    tx(
      funds(ada, 1_000),
      [wallet_output(funds(ada - 1_000_000, 900), state(11_500, 100))],
      interval.between(10_600, 10_600),
      state(0, 0),
    ),
  )
}

test other_token_outflow_rejected() fail {
  let before = assets.merge(
    funds(ada, 1_000),
    assets.from_asset(other_policy, "X", 10),
  )
  check(
    tx(
      before,
      [wallet_output(funds(ada, 900), state(11_500, 100))],
      interval.between(10_600, 10_600),
      state(0, 0),
    ),
  )
}

test decoy_output_without_nft_counts_as_outflow() fail {
  // 200 tUSD moved to an output at the wallet address that does not carry the
  // wallet NFT: it is not wallet money any more, so it counts as spent.
  let decoy = Output {
    address: from_script(wallet_policy),
    value: funds(2_000_000, 200),
    datum: datum_with([Pair(own_hash, state_data(state(11_500, 0)))]),
    reference_script: None,
  }
  check(
    tx(
      funds(ada, 1_000),
      [wallet_output(funds(ada, 800), state(11_500, 200)), decoy],
      interval.between(10_600, 10_600),
      state(0, 0),
    ),
  )
}

test token_inflow_in_spend_rejected() fail {
  // A negative outflow must not lower the amount charged in the period.
  charge(11_000, 900, 1_000, state(11_500, 100), state(11_500, 0))
}

// ------------------------------------------- anchor freshness (registration)

test anchor_recent_at_the_limit_accepted() {
  // The subscription expires exactly 10 minutes after its start.
  anchor_recent(interval.between(anchor, anchor + max_anchor_lag), anchor)
}

test anchor_recent_future_anchor_accepted() {
  // A start in the future (a free trial) is fine.
  anchor_recent(interval.between(0, 1_000), anchor)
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
