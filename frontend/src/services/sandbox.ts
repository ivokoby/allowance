/**
 * The sandbox: AllowanceService on simulated data, so every action can be
 * tried without a wallet. It applies the same limits the on-chain rule
 * enforces (per-period cap, one recipient, owner-only management) and runs a
 * collector that charges what is due, like the real one. Nothing here touches
 * a chain; the screens mark it as simulated. Kept in localStorage.
 */
import { reactive } from 'vue'
import { availableNow, periodEnd } from '@/lib/period'
import { formatInterval, formatUnits } from '@/lib/format'
import { notify } from '@/lib/notify'
import type { Account, AgentGrant, AllowanceService, AttackKind, CloseResult, LedgerEvent, Merchant, NewPlan, Plan, Row, Token, Verdict } from './types'

const MIN = 60_000
const DAY = 86_400_000
const KEY = 'allowance:sandbox:v3'
const ACCOUNT_ID = 'sandbox#0'
const AGENT_COLOR = '#eab308'

const tUSD: Token = { symbol: 'tUSD', decimals: 6, unit: 'sandbox.tUSD' }
const units = (n: number) => BigInt(Math.round(n * 1_000_000))

const MERCHANTS: Merchant[] = [
  { id: 'northwind', name: 'Northwind Studio', payoutAddress: 'addr_test1qqsandboxnorthwind', color: '#3b82f6', featured: true },
  { id: 'atlas', name: 'Atlas API', payoutAddress: 'addr_test1qqsandboxatlas', color: '#f59e0b', featured: true },
]

const PLANS: Plan[] = [
  { id: 'live', merchantId: 'northwind', title: 'Live demo · every minute', blurb: 'A short period so a whole billing cycle fits in a demo.', token: tUSD, price: units(1), interval: MIN, suggestedPeriods: 10 },
  { id: 'pro', merchantId: 'northwind', title: 'Pro plan', blurb: 'A design tool subscription, billed every 30 days.', token: tUSD, price: units(10), interval: 30 * DAY, suggestedPeriods: 3 },
  { id: 'retainer', merchantId: 'northwind', title: 'Studio retainer', blurb: 'A team or a DAO pays its studio up to this much a month.', token: tUSD, price: units(500), interval: 30 * DAY, suggestedPeriods: 1 },
  { id: 'atlas-weekly', merchantId: 'atlas', title: 'Weekly API quota', blurb: 'Usage-based API access, settled every week.', token: tUSD, price: units(25), interval: 7 * DAY, suggestedPeriods: 4 },
]

const fakeHash = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')
const wait = (ms = 900) => new Promise((r) => setTimeout(r, ms))

interface State {
  account: Account | null
  events: LedgerEvent[]
  merchants: Merchant[]
  plans: Plan[]
}

function subscriptionRow(plan: Plan, anchor: number, index: number): Row {
  const m = MERCHANTS.find((x) => x.id === plan.merchantId)
  return {
    id: `${ACCOUNT_ID}/${plan.id}@${anchor}`,
    accountId: ACCOUNT_ID,
    index,
    kind: 'subscription',
    label: plan.id,
    title: plan.title,
    payee: m?.name ?? 'A merchant',
    color: m?.color ?? '#737373',
    merchantId: plan.merchantId,
    planId: plan.id,
    recipient: m?.payoutAddress ?? '',
    maxSpend: plan.price,
    interval: plan.interval,
    anchor,
    state: { period: 0, accSpend: 0n },
  }
}

function seed(): State {
  const now = Date.now()
  const pro = PLANS[1]!
  const live = PLANS[0]!
  const proAnchor = now - 12 * DAY
  const agentAnchor = now - 3 * DAY
  const week = 7 * DAY
  const rows: Row[] = [
    subscriptionRow(live, now - 3 * MIN - 20_000, 0),
    { ...subscriptionRow(pro, proAnchor, 1), state: { period: periodEnd(proAnchor, pro.interval, now), accSpend: pro.price } },
    {
      id: `${ACCOUNT_ID}/research-agent@${agentAnchor}`,
      accountId: ACCOUNT_ID,
      index: 2,
      kind: 'agent',
      label: 'research-agent',
      title: 'Research agent',
      payee: 'Atlas API',
      color: AGENT_COLOR,
      merchantId: 'atlas',
      recipient: MERCHANTS[1]!.payoutAddress,
      spenderKey: 'a9'.repeat(28),
      maxSpend: units(50),
      interval: week,
      anchor: agentAnchor,
      state: { period: periodEnd(agentAnchor, week, now), accSpend: units(30) },
    },
  ]
  const ev = (at: number, e: Omit<LedgerEvent, 'id' | 'txHash' | 'at' | 'accountId'>): LedgerEvent => {
    const txHash = fakeHash()
    return { ...e, id: `${txHash}:0`, txHash, at, accountId: ACCOUNT_ID }
  }
  return {
    account: { id: ACCOUNT_ID, owner: 'sandbox', balance: units(120), lovelace: 2_600_000n, rows },
    events: [
      ev(now - 2 * 3_600_000, { kind: 'charge', amount: units(18), label: 'research-agent', recipient: MERCHANTS[1]!.payoutAddress, period: rows[2]!.state.period }),
      ev(now - 26 * 3_600_000, { kind: 'charge', amount: units(12), label: 'research-agent', recipient: MERCHANTS[1]!.payoutAddress, period: rows[2]!.state.period }),
      ev(agentAnchor, { kind: 'grant', label: 'research-agent' }),
      ev(proAnchor + 2 * MIN, { kind: 'charge', amount: pro.price, label: 'pro', recipient: MERCHANTS[0]!.payoutAddress, period: rows[1]!.state.period }),
      ev(proAnchor, { kind: 'open', amount: units(180) }),
    ],
    merchants: [],
    plans: [],
  }
}

const json = {
  replacer: (_k: string, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v),
  reviver: (_k: string, v: unknown) => (typeof v === 'string' && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v),
}

function load(): State {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? (JSON.parse(raw, json.reviver) as State) : seed()
  } catch {
    return seed()
  }
}

export function createSandboxService(): AllowanceService & { reset(): void } {
  const state = reactive<State>(load())
  const sync = reactive({ loading: false, error: '', updatedAt: Date.now(), ready: true })
  const save = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(state, json.replacer))
    } catch {
      // not kept: the sandbox still works for this visit
    }
  }
  const merchants = () => [...MERCHANTS, ...state.merchants]
  const plans = () => [...PLANS, ...state.plans]

  function record(e: Omit<LedgerEvent, 'id' | 'txHash' | 'at' | 'accountId'>): string {
    const txHash = fakeHash()
    state.events.unshift({ ...e, id: `${txHash}:0`, txHash, at: Date.now(), accountId: ACCOUNT_ID })
    if (state.events.length > 200) state.events.length = 200
    return txHash
  }

  function need(): Account {
    if (!state.account) throw new Error('The sandbox wallet is closed. Subscribe to a plan to open a new one.')
    return state.account
  }

  function rowOf(rowId: string): { account: Account; row: Row } {
    const account = need()
    const row = account.rows.find((r) => r.id === rowId)
    if (!row) throw new Error('This allowance is gone')
    return { account, row }
  }

  const left = (row: Row, now = Date.now()) => availableNow({ anchor: row.anchor, interval: row.interval, maxSpend: row.maxSpend }, row.state, Math.max(now, row.anchor))

  /** The rule: at most what is left this period, never more than the wallet holds. */
  function take(account: Account, row: Row, amount: bigint): string {
    const now = Date.now()
    const end = periodEnd(row.anchor, row.interval, now)
    row.state = { period: end, accSpend: (row.state.period === end ? row.state.accSpend : 0n) + amount }
    account.balance -= amount
    const txHash = record({ kind: 'charge', amount, label: row.label, recipient: row.recipient, period: end })
    save()
    return txHash
  }

  // The collector: every second, charge each subscription that is due and funded.
  let running = false
  function start() {
    if (running) return
    running = true
    setInterval(() => {
      const account = state.account
      if (!account) return
      for (const row of account.rows) {
        if (row.kind !== 'subscription' || Date.now() < row.anchor + 4_000) continue
        if (left(row) < row.maxSpend || account.balance < row.maxSpend) continue
        const txHash = take(account, row, row.maxSpend)
        notify({ kind: 'charge', title: `${row.payee} charged ${formatUnits(row.maxSpend)} tUSD`, body: `${row.title} · simulated collector`, txHash, color: row.color })
      }
    }, 1_000)
  }

  const done = (title: string, txHash: string) => notify({ kind: 'success', title, body: 'Simulated: nothing was sent to a chain.', txHash })

  return {
    mode: 'sandbox',
    token: tUSD,
    sync,
    costs: { accountLovelace: 2_600_000n, fee: 400_000n },
    async refresh() {},
    merchants,
    plans,
    plan: (id) => plans().find((p) => p.id === id),
    accounts() {
      start()
      return state.account ? [state.account] : []
    },
    account() {
      start()
      return state.account ?? undefined
    },
    canSign: () => true,
    events: () => state.events,
    ownMerchant: () => state.merchants[0],

    async subscribe(planId, deposit) {
      const plan = plans().find((p) => p.id === planId)
      if (!plan) throw new Error('Unknown plan')
      await wait(1100)
      const now = Date.now()
      if (!state.account) {
        state.account = { id: ACCOUNT_ID, owner: 'sandbox', balance: 0n, lovelace: 2_600_000n, rows: [] }
        record({ kind: 'open', amount: deposit })
      } else if (deposit > 0n) record({ kind: 'deposit', amount: deposit })
      const account = state.account
      if (account.rows.some((r) => r.planId === planId)) throw new Error('This wallet is already subscribed to that plan')
      account.balance += deposit
      const m = merchants().find((x) => x.id === plan.merchantId)
      account.rows.push({ ...subscriptionRow(plan, now, account.rows.length), payee: m?.name ?? 'A merchant', color: m?.color ?? '#737373', recipient: m?.payoutAddress ?? '' })
      const txHash = record({ kind: 'grant', label: plan.id })
      save()
      done(`Subscribed to ${plan.title}`, txHash)
      return { txHash }
    },

    async grantAgent(grant: AgentGrant) {
      await wait(1100)
      if (!state.account) {
        state.account = { id: ACCOUNT_ID, owner: 'sandbox', balance: 0n, lovelace: 2_600_000n, rows: [] }
        record({ kind: 'open', amount: grant.deposit ?? 0n })
      }
      const account = state.account
      if (grant.replaces !== undefined) account.rows = account.rows.filter((r) => !(r.kind === 'agent' && r.label === grant.replaces))
      account.balance += grant.deposit ?? 0n
      const now = Date.now()
      const m = merchants().find((x) => x.payoutAddress === grant.recipient)
      account.rows.push({
        id: `${ACCOUNT_ID}/${grant.label}@${now}`,
        accountId: ACCOUNT_ID,
        index: account.rows.length,
        kind: 'agent',
        label: grant.label,
        title: grant.label.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()),
        payee: m?.name ?? 'Its provider',
        color: AGENT_COLOR,
        merchantId: m?.id,
        recipient: grant.recipient,
        spenderKey: grant.spenderKey,
        maxSpend: grant.maxSpend,
        interval: grant.interval,
        anchor: now,
        state: { period: 0, accSpend: 0n },
      })
      account.rows.forEach((r, i) => (r.index = i))
      const txHash = record({ kind: 'grant', label: grant.label })
      save()
      done(`Budget set: ${formatUnits(grant.maxSpend)} tUSD / ${formatInterval(grant.interval)}`, txHash)
      return { txHash }
    },

    async revoke(rowId) {
      const { account, row } = rowOf(rowId)
      await wait()
      account.rows = account.rows.filter((r) => r.id !== rowId)
      account.rows.forEach((r, i) => (r.index = i))
      const txHash = record({ kind: 'revoke', label: row.label })
      save()
      done(`${row.title} ${row.kind === 'agent' ? 'revoked' : 'cancelled'}. ${row.payee} can no longer charge.`, txHash)
      return { txHash }
    },

    async addFunds(amount) {
      const account = need()
      if (amount <= 0n) throw new Error('Enter an amount')
      await wait()
      account.balance += amount
      const txHash = record({ kind: 'deposit', amount })
      save()
      done(`${formatUnits(amount)} tUSD added to your wallet`, txHash)
      return { txHash }
    },

    async withdraw(amount) {
      const account = need()
      if (amount <= 0n || amount > account.balance) throw new Error('The wallet holds less than that')
      await wait()
      account.balance -= amount
      const txHash = record({ kind: 'withdraw', amount })
      save()
      done(`${formatUnits(amount)} tUSD back in your own wallet`, txHash)
      return { txHash }
    },

    async close(): Promise<CloseResult> {
      const account = need()
      await wait(1100)
      const result = { tokens: account.balance, lovelace: account.lovelace, txHash: record({ kind: 'close', amount: account.balance }) }
      state.account = null
      save()
      done('Wallet closed. Everything returned to you.', result.txHash)
      return result
    },

    async faucet(amount) {
      await wait()
      const txHash = fakeHash()
      done(`${formatUnits(amount)} test tUSD minted`, txHash)
      return { txHash }
    },

    async charge(rowId, amount) {
      const { account, row } = rowOf(rowId)
      const ask = amount ?? row.maxSpend
      if (ask <= 0n) throw new Error('Nothing to charge')
      if (ask > left(row)) throw new Error('Over this period’s limit: the rule would refuse this transaction')
      if (ask > account.balance) throw new Error('The wallet holds less than that')
      await wait()
      const txHash = take(account, row, ask)
      notify({ kind: 'charge', title: `${row.payee} charged ${formatUnits(ask)} tUSD`, body: `${row.title} · simulated`, txHash, color: row.color })
      return { txHash, amount: ask }
    },

    async attempt(rowId, attack: AttackKind): Promise<Verdict> {
      const { row } = rowOf(rowId)
      const t0 = performance.now()
      await wait(1200)
      const allowed = left(row)
      const asked = attack === 'over' || attack === 'twice' ? allowed + row.maxSpend : allowed
      return {
        refused: attack !== 'valid' || allowed === 0n,
        attack,
        asked,
        allowed,
        message: attack === 'valid' ? 'Inside the limit, to the right address, with the right key. It would be accepted (simulated here).' : 'Could not charge: the on-chain rules rejected it (simulated here; live mode runs the real contract).',
        ms: Math.round(performance.now() - t0),
        simulated: true,
      }
    },

    async createMerchant(name: string, list: NewPlan[]) {
      await wait(1200)
      const id = 'own-' + fakeHash().slice(0, 6)
      const merchant: Merchant = { id, name, payoutAddress: 'addr_test1qqsandbox' + id, color: '#22c55e' }
      state.merchants.push(merchant)
      list.forEach((p, i) =>
        state.plans.push({ id: `${id}.${i}`, merchantId: id, title: p.title, blurb: p.description, token: tUSD, price: p.price, interval: p.interval, suggestedPeriods: p.suggestedPeriods }),
      )
      save()
      const txHash = fakeHash()
      done(`${name} is open`, txHash)
      return { merchant, txHash }
    },

    reset() {
      Object.assign(state, seed())
      save()
    },
  }
}
