/**
 * Demo implementation of AllowanceService: the same rules the validators
 * enforce, simulated in the browser, so the UI can be designed and shown
 * before the off-chain transaction builders are ready. Persisted in localStorage.
 */
import { reactive } from 'vue'
import { availableNow, periodEnd } from '@/lib/period'
import type { AllowanceService, CancelResult, Charge, Merchant, NewPlan, Plan, Subscription, Token } from './types'

const MIN = 60_000
const DAY = 86_400_000
const KEY = 'allowance:demo:v1'

/** The wallet UTxO (3 ADA) + 3 registered rules × 2 ADA deposit, all refundable on cancel. */
export const LOCKED_LOVELACE = 9_000_000n

const tUSD: Token = { symbol: 'tUSD', decimals: 6, unit: '' }
const units = (n: number) => BigInt(Math.round(n * 1_000_000))

const MERCHANTS: Merchant[] = [
  { id: 'northwind', name: 'Northwind Studio', payoutAddress: 'addr_test1qz…northwind', color: '#3b82f6', featured: true },
  { id: 'atlas', name: 'Atlas API', payoutAddress: 'addr_test1qr…atlas', color: '#f59e0b', featured: true },
  { id: 'agent', name: 'Research agent', payoutAddress: 'addr_test1qp…agent', color: '#a855f7', featured: true },
]

const PLANS: Plan[] = [
  {
    id: 'northwind-pro', merchantId: 'northwind', title: 'Pro plan', persona: 'subscriber',
    blurb: 'Design tool subscription, billed monthly.', token: tUSD, price: units(10), interval: 30 * DAY, suggestedPeriods: 3,
  },
  {
    id: 'atlas-weekly', merchantId: 'atlas', title: 'Weekly API quota', persona: 'subscriber',
    blurb: 'Usage-based API access, settled every week.', token: tUSD, price: units(25), interval: 7 * DAY, suggestedPeriods: 4,
  },
  {
    id: 'agent-budget', merchantId: 'agent', title: 'Agent budget', persona: 'agent',
    blurb: 'Your AI agent may spend up to this much per week, and only with this provider.', token: tUSD, price: units(50), interval: 7 * DAY, suggestedPeriods: 2,
  },
  {
    id: 'live-demo', merchantId: 'northwind', title: 'Live demo · 5 min', persona: 'subscriber',
    blurb: 'Short period so a whole billing cycle fits in a presentation.', token: tUSD, price: units(1), interval: 5 * MIN, suggestedPeriods: 5,
  },
]

const fakeHash = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')
const fakeAddr = () => 'addr_test1wz' + fakeHash().slice(0, 50)
const wait = (ms = 700) => new Promise((r) => setTimeout(r, ms))

function seed(): Subscription[] {
  const now = Date.now()
  const pro = PLANS[0]!
  const anchor = now - 12 * DAY
  return [
    {
      id: 'sub-seed-1', planId: pro.id, walletAddress: fakeAddr(), anchor, balance: units(20), lockedLovelace: LOCKED_LOVELACE,
      state: { period: periodEnd(anchor, pro.interval, now), accSpend: pro.price },
      charges: [{ at: anchor + 2 * MIN, amount: pro.price, txHash: fakeHash() }], status: 'active',
    },
  ]
}

// bigint is not JSON — store as strings
function load(): Subscription[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return seed()
    return JSON.parse(raw, (_k, v) => (typeof v === 'string' && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v))
  } catch {
    return seed()
  }
}
function save(subs: Subscription[]) {
  localStorage.setItem(KEY, JSON.stringify(subs, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v)))
}

export function createDemoService(): AllowanceService & { reset(): void } {
  const subs = reactive<Subscription[]>(load())
  const persist = () => save(subs)
  const find = (id: string) => {
    const s = subs.find((x) => x.id === id)
    if (!s || s.status !== 'active') throw new Error('Subscription not found or already cancelled')
    return s
  }
  const planOf = (s: Subscription) => PLANS.find((p) => p.id === s.planId)!

  return {
    mode: 'demo',
    lockedLovelace: LOCKED_LOVELACE,
    sync: { loading: false, error: '', updatedAt: 0 },
    async refresh() {},
    mine: () => subs,
    async faucet() {
      await wait()
      return fakeHash()
    },
    merchants: () => MERCHANTS,
    ownMerchant: () => MERCHANTS.find((m) => m.id.startsWith('own-')),
    async createMerchant(name: string, plans: NewPlan[]) {
      await wait(1200)
      const id = 'own-' + fakeHash().slice(0, 6)
      const merchant: Merchant = { id, name, payoutAddress: fakeAddr(), color: '#22c55e' }
      MERCHANTS.push(merchant)
      plans.forEach((p, i) =>
        PLANS.push({ id: `${id}.${i}`, merchantId: id, title: p.title, blurb: p.description, token: tUSD, price: p.price, interval: p.interval, suggestedPeriods: p.suggestedPeriods, persona: 'subscriber' }),
      )
      return { merchant, txHash: fakeHash() }
    },
    plans: () => PLANS,
    plan: (id) => PLANS.find((p) => p.id === id),
    subscriptions: () => subs,

    async subscribe(planId, deposit) {
      const plan = PLANS.find((p) => p.id === planId)
      if (!plan) throw new Error('Unknown plan')
      if (deposit < plan.price) throw new Error('Deposit at least one period')
      await wait(1200)
      const sub: Subscription = {
        id: 'sub-' + fakeHash().slice(0, 8), planId, walletAddress: fakeAddr(), anchor: Date.now(), balance: deposit,
        lockedLovelace: LOCKED_LOVELACE, state: { period: 0, accSpend: 0n }, charges: [], status: 'active',
      }
      subs.unshift(sub)
      persist()
      return sub
    },

    async topUp(id, amount) {
      const s = find(id)
      if (amount <= 0n) throw new Error('Amount must be positive')
      await wait()
      s.balance += amount
      persist()
    },

    // Same checks as token_period_limit + full_recipient_allow_list.
    async charge(id, amount) {
      const s = find(id)
      const plan = planOf(s)
      const now = Date.now()
      const allowed = availableNow({ ...plan, maxSpend: plan.price, anchor: s.anchor }, s.state, now)
      if (amount <= 0n) throw new Error('Nothing to charge')
      if (amount > allowed) throw new Error('Over this period’s limit — the rule would reject this transaction')
      if (amount > s.balance) throw new Error('Not enough balance in the wallet')
      await wait()
      const end = periodEnd(s.anchor, plan.interval, now)
      s.state = { period: end, accSpend: (end === s.state.period ? s.state.accSpend : 0n) + amount }
      s.balance -= amount
      const c: Charge = { at: now, amount, txHash: fakeHash() }
      s.charges.unshift(c)
      persist()
      return c
    },

    async cancel(id): Promise<CancelResult> {
      const s = find(id)
      await wait(1000)
      const res = { tokens: s.balance, lovelace: s.lockedLovelace, txHash: fakeHash() }
      s.balance = 0n
      s.status = 'cancelled'
      persist()
      return res
    },

    reset() {
      subs.splice(0, subs.length, ...seed())
      persist()
    },
  }
}
