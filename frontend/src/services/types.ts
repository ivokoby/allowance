import type { PeriodState } from '@/lib/period'

export interface Token {
  symbol: string
  decimals: number
  /** Policy id + asset name hex; empty until the tUSD policy is deployed. */
  unit: string
}

export interface Merchant {
  id: string
  name: string
  /** Where charges are paid (the only allowed recipient). */
  payoutAddress: string
  /** Accent used across the UI for this merchant. */
  color: string
}

export interface Plan {
  id: string
  merchantId: string
  title: string
  blurb: string
  token: Token
  /** Max token units per period (`max_spend`). */
  price: bigint
  /** Period length in ms (`interval`). */
  interval: number
  /** How many periods the checkout suggests pre-funding. */
  suggestedPeriods: number
  /** Persona shown on the landing: a person, or an AI agent with a budget. */
  persona: 'subscriber' | 'agent'
}

export interface Charge {
  at: number
  amount: bigint
  txHash: string
}

export interface Subscription {
  id: string
  planId: string
  /** Address of the subscriber's smart wallet (script address). */
  walletAddress: string
  /** Subscription start (`anchor`). */
  anchor: number
  /** Token units held in the wallet. */
  balance: bigint
  /** Refundable ADA locked by the wallet (min UTxO + rule registration deposits). */
  lockedLovelace: bigint
  state: PeriodState
  charges: Charge[]
  status: 'active' | 'cancelled'
}

export interface CancelResult {
  tokens: bigint
  lovelace: bigint
  txHash: string
}

/**
 * Everything the screens need from the chain. The demo implementation keeps
 * state in the browser; the on-chain one will build transactions with the
 * off-chain builders and sign them through the CIP-30 wallet module.
 */
export interface AllowanceService {
  readonly mode: 'demo' | 'chain'
  merchants(): Merchant[]
  plans(): Plan[]
  plan(id: string): Plan | undefined
  subscriptions(): Subscription[]
  subscribe(planId: string, deposit: bigint): Promise<Subscription>
  topUp(subscriptionId: string, amount: bigint): Promise<void>
  charge(subscriptionId: string, amount: bigint): Promise<Charge>
  cancel(subscriptionId: string): Promise<CancelResult>
}
