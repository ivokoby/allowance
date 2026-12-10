import { describe, expect, it } from 'vitest'
import { availableNow, chargeWindow, periodEnd, spentThisPeriod } from './period'

const DAY = 86_400_000
const plan = { anchor: 1_000 * DAY, interval: 30 * DAY, maxSpend: 10_000_000n }

describe('periodEnd', () => {
  it('starts the first period at the anchor', () => {
    expect(periodEnd(plan.anchor, plan.interval, plan.anchor)).toBe(plan.anchor + plan.interval)
  })

  it('moves to the next period exactly at the boundary', () => {
    const end = plan.anchor + plan.interval
    expect(periodEnd(plan.anchor, plan.interval, end - 1)).toBe(end)
    expect(periodEnd(plan.anchor, plan.interval, end)).toBe(end + plan.interval)
  })

  it('rejects times before the anchor', () => {
    expect(() => periodEnd(plan.anchor, plan.interval, plan.anchor - 1)).toThrow()
  })
})

describe('availableNow', () => {
  it('is the full price in a fresh period', () => {
    expect(availableNow(plan, { period: 0, accSpend: 0n }, plan.anchor + DAY)).toBe(plan.maxSpend)
  })

  it('subtracts what was already charged in the same period', () => {
    const state = { period: plan.anchor + plan.interval, accSpend: 4_000_000n }
    expect(availableNow(plan, state, plan.anchor + 2 * DAY)).toBe(6_000_000n)
  })

  it('is zero once the period budget is used', () => {
    const state = { period: plan.anchor + plan.interval, accSpend: plan.maxSpend }
    expect(availableNow(plan, state, plan.anchor + 29 * DAY)).toBe(0n)
  })

  it('resets in the next period', () => {
    const state = { period: plan.anchor + plan.interval, accSpend: plan.maxSpend }
    expect(availableNow(plan, state, plan.anchor + 31 * DAY)).toBe(plan.maxSpend)
    expect(spentThisPeriod(plan, state, plan.anchor + 31 * DAY)).toBe(0n)
  })

  it('is zero before the subscription starts', () => {
    expect(availableNow(plan, { period: 0, accSpend: 0n }, plan.anchor - DAY)).toBe(0n)
  })
})

describe('chargeWindow', () => {
  it('never crosses the period end', () => {
    const end = plan.anchor + plan.interval
    const w = chargeWindow(plan.anchor, plan.interval, end - 1_000)
    expect(w.validUntil).toBeLessThan(end)
    expect(periodEnd(plan.anchor, plan.interval, w.validFrom)).toBe(periodEnd(plan.anchor, plan.interval, w.validUntil))
  })
})
