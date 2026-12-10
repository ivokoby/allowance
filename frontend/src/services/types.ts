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
  /** Payment key hash that signs its charges (on chain only). */
  keyHash?: string
  /** Listed by this app's deployment, as opposed to self-listed in the on-chain directory. */
  featured?: boolean
}

/** A plan as a new merchant writes it in the web form. */
export interface NewPlan {
  title: string
  description: string
  /** Token units per period. */
  price: bigint
  interval: number
  suggestedPeriods: number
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
  /** Payment key hash of the subscriber (the wallet's admin). */
  admin?: string
  /** Hash of a transaction this browser submitted that the chain index may not show yet. */
  pending?: string
}

export interface CancelResult {
  tokens: bigint
  lovelace: bigint
  txHash: string
}

/**
 * Everything the screens need from the chain. The demo implementation keeps
 * state in the browser; the on-chain one (chain.ts) builds transactions with
 * the Allowance SDK and signs them through the connected CIP-30 wallet.
 */
export interface AllowanceService {
  readonly mode: 'demo' | 'chain'
  /** Refundable ADA a new subscription locks: the wallet UTxO + the three rules' registration deposits. */
  readonly lockedLovelace: bigint
  /** State of the last read of the chain (always idle in the demo). */
  readonly sync: { loading: boolean; error: string; updatedAt: number }
  refresh(): Promise<void>
  merchants(): Merchant[]
  plans(): Plan[]
  plan(id: string): Plan | undefined
  /** Every subscription to the merchants (what a merchant sees). */
  subscriptions(): Subscription[]
  /** The connected wallet's own subscriptions. */
  mine(): Subscription[]
  subscribe(planId: string, deposit: bigint): Promise<Subscription>
  topUp(subscriptionId: string, amount: bigint): Promise<void>
  charge(subscriptionId: string, amount: bigint): Promise<Charge>
  cancel(subscriptionId: string): Promise<CancelResult>
  /** Mint test tUSD to the connected wallet (testnets only). Returns the tx hash. */
  faucet(amount: bigint): Promise<string>
  /** The merchant the connected wallet runs, if any. */
  ownMerchant(): Merchant | undefined
  /**
   * Open a shop: the connected wallet becomes a merchant (its key is the only
   * one that may charge) and its plans are published in the on-chain directory.
   */
  createMerchant(name: string, plans: NewPlan[]): Promise<{ merchant: Merchant; txHash: string }>
}
