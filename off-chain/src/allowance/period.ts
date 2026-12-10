// Period arithmetic, the same as the on-chain `token_period_limit` rule
// (spec/allowance.md): period k is [anchor + k·interval, anchor + (k+1)·interval)
// and the rule's `period` value is the END of the period an instant falls in.
// All times are POSIX milliseconds.

import type { PeriodState } from "./types.js";

/** End (exclusive) of the period containing `time`. Same formula as the validator. */
export function periodEnd(anchor: number, interval: number, time: number): number {
  if (!(interval > 0)) throw new RangeError("interval must be positive");
  if (time < anchor) throw new RangeError("time is before the subscription start");
  return anchor + (Math.floor((time - anchor) / interval) + 1) * interval;
}

/** Charged so far in the period containing `now` (0 once a new period starts). */
export function spentThisPeriod(
  anchor: number,
  interval: number,
  state: PeriodState,
  now: number,
): bigint {
  if (now < anchor) return 0n;
  return periodEnd(anchor, interval, now) === state.period ? state.accSpend : 0n;
}

/** What the merchant may still charge in the period containing `now`. */
export function availableNow(
  anchor: number,
  interval: number,
  price: bigint,
  state: PeriodState,
  now: number,
): bigint {
  if (now < anchor) return 0n;
  const spent = spentThisPeriod(anchor, interval, state, now);
  return spent >= price ? 0n : price - spent;
}

/** The state the rule requires after charging `amount` at `now`. */
export function nextState(
  anchor: number,
  interval: number,
  state: PeriodState,
  now: number,
  amount: bigint,
): PeriodState {
  const end = periodEnd(anchor, interval, now);
  return { period: end, accSpend: (end === state.period ? state.accSpend : 0n) + amount };
}

/** Longest validity of a charge transaction (ms). Short, so time stays accurate. */
export const CHARGE_TTL_MS = 120_000;

/** A charge needs at least this much time left in the period (ms). */
export const MIN_CHARGE_WINDOW_MS = 30_000;

/**
 * Validity range of a charge at `now`: it must lie inside the current period,
 * or the rule rejects it. `slotLengthMs` keeps the upper bound one slot clear
 * of the period end. Returns null when too little of the period is left.
 */
export function chargeWindow(
  anchor: number,
  interval: number,
  now: number,
  slotLengthMs = 1000,
): { validFrom: number; validUntil: number } | null {
  const end = periodEnd(anchor, interval, now);
  const validUntil = Math.min(end - slotLengthMs, now + CHARGE_TTL_MS);
  if (validUntil - now < Math.min(MIN_CHARGE_WINDOW_MS, interval / 4)) return null;
  return { validFrom: now, validUntil };
}

/** Start of the next period after `now`. */
export function nextPeriodStart(anchor: number, interval: number, now: number): number {
  return now < anchor ? anchor : periodEnd(anchor, interval, now);
}
