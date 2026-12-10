/**
 * Period arithmetic, mirroring the on-chain `token_period_limit` rule
 * (spec/allowance.md): period k is [anchor + k·interval, anchor + (k+1)·interval),
 * and the rule's `period` value is the END of the period a time falls in.
 * All times are POSIX milliseconds.
 */
export interface PeriodState {
  /** End of the last charged period (0 = never charged). */
  period: number
  /** Tokens already paid out in that period. */
  accSpend: bigint
}

/** End of the period containing `t` — same formula as the validator. */
export function periodEnd(anchor: number, interval: number, t: number): number {
  if (interval <= 0) throw new Error('interval must be positive')
  if (t < anchor) throw new Error('time is before the subscription start')
  return anchor + (Math.floor((t - anchor) / interval) + 1) * interval
}

/** What the merchant may still charge right now. */
export function availableNow(
  plan: { anchor: number; interval: number; maxSpend: bigint },
  state: PeriodState,
  now: number,
): bigint {
  if (now < plan.anchor) return 0n
  const end = periodEnd(plan.anchor, plan.interval, now)
  const spent = end === state.period ? state.accSpend : 0n
  return spent >= plan.maxSpend ? 0n : plan.maxSpend - spent
}

/** Spent so far in the current period (0 once a new period starts). */
export function spentThisPeriod(plan: { anchor: number; interval: number }, state: PeriodState, now: number): bigint {
  if (now < plan.anchor) return 0n
  return periodEnd(plan.anchor, plan.interval, now) === state.period ? state.accSpend : 0n
}

/**
 * A validity range for a charge transaction that stays inside the current
 * period (the validator rejects ranges that cross a period end).
 */
export function chargeWindow(anchor: number, interval: number, now: number, maxLengthMs = 10 * 60_000) {
  const end = periodEnd(anchor, interval, now)
  return { validFrom: now, validUntil: Math.min(end - 1, now + maxLengthMs) }
}
