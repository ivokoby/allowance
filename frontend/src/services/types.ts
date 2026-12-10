import type { PeriodState } from '@/lib/period'

export interface Token {
  symbol: string
  decimals: number
  /** Policy id + asset name hex. */
  unit: string
}

export interface Merchant {
  id: string
  name: string
  /** Where charges are paid (the only allowed recipient). */
  payoutAddress: string
  /** Accent used across the UI for this merchant. */
  color: string
  /** Payment key hash of its admin key (governs its Settings, signs its profile). */
  keyHash?: string
  /** Policy id of its Settings instance: what a subscription names as its spender. */
  settingsPolicy?: string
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
  /** Max token units per period. */
  price: bigint
  /** Period length in ms. */
  interval: number
  /** How many periods the checkout suggests pre-funding. */
  suggestedPeriods: number
}

/**
 * One allowance of an account: who may take how much per period, and only by
 * paying whom. A subscription is charged by a merchant's charging keys; an
 * agent's budget is spent by the agent's own key.
 */
export interface Row {
  id: string
  accountId: string
  /** Position in the account's on-chain table. */
  index: number
  kind: 'subscription' | 'agent'
  /** The row's on-chain name: a plan id, an agent's name. */
  label: string
  /** What the UI calls it. */
  title: string
  /** Who gets paid, by name when known. */
  payee: string
  color: string
  merchantId?: string
  planId?: string
  /** The only address payments may go to. */
  recipient: string
  /** The agent's key hash (agent rows). */
  spenderKey?: string
  maxSpend: bigint
  interval: number
  anchor: number
  state: PeriodState
}

/** One wallet: a single balance and every permission given over it. */
export interface Account {
  /** Its seed, as "txHash#index". */
  id: string
  /** Payment key hash of the owner. */
  owner: string
  /** Token units held. */
  balance: bigint
  /** ADA held by the account UTxO (returned when the account is closed). */
  lovelace: bigint
  rows: Row[]
  /** The deployment's example account, shown to visitors without a wallet. */
  example?: boolean
  /** A transaction this browser submitted that the chain index may not show yet. */
  pending?: string
}

export type EventKind = 'open' | 'charge' | 'deposit' | 'withdraw' | 'grant' | 'revoke' | 'close'

/** Something that happened to an account, read from the chain's history. */
export interface LedgerEvent {
  id: string
  txHash: string
  at: number
  accountId: string
  kind: EventKind
  /** Token units moved (charge, deposit, withdraw, open, close). */
  amount?: bigint
  /** The row it concerns (charge, grant, revoke). */
  label?: string
  /** End of the period a charge paid for, from its on-chain receipt. */
  period?: number
  /** Who was paid (charge). */
  recipient?: string
}

export interface TxResult {
  txHash: string
}

export interface CloseResult extends TxResult {
  tokens: bigint
  lovelace: bigint
}

/** Things a spender could try that the on-chain rule refuses, and the one it accepts: a valid charge. */
export type AttackKind = 'over' | 'twice' | 'elsewhere' | 'stranger' | 'ada' | 'valid'

/** What the on-chain rule answered when a transaction was built and the contract run on it. */
export interface Verdict {
  refused: boolean
  attack: AttackKind
  /** What the transaction asked for and what the rule allows, in token units. */
  asked: bigint
  allowed: bigint
  /** The evaluator's own words, shortened. */
  message: string
  /** How long the evaluation took. */
  ms: number
  simulated?: boolean
}

/** Someone asking the owner for a permission: shown as a card to approve or deny. */
export interface PermissionRequest {
  id: string
  /** Who asks, by name. */
  from: string
  label: string
  title: string
  spenderKey: string
  recipient: string
  maxSpend: bigint
  interval: number
  reason: string
  /** The label of a row this would replace (a bigger budget for the same agent). */
  replaces?: string
}

export interface AgentGrant {
  label: string
  spenderKey: string
  recipient: string
  maxSpend: bigint
  interval: number
  deposit?: bigint
  /** Remove the row with this label in the same transaction. */
  replaces?: string
}

/**
 * Everything the screens need. The live implementation (chain.ts) reads the
 * chain and builds real transactions with the Allowance SDK, signed by the
 * connected CIP-30 wallet; the sandbox (sandbox.ts) applies the same limits to
 * simulated data in the browser, so every action can be tried without a wallet.
 */
export interface AllowanceService {
  readonly mode: 'live' | 'sandbox'
  readonly token: Token
  /** State of the last read of the chain. */
  readonly sync: { loading: boolean; error: string; updatedAt: number; ready: boolean }
  /** ADA a new account locks (returned on close), and the usual network fee of an action. */
  readonly costs: { accountLovelace: bigint; fee: bigint }
  refresh(): Promise<void>
  merchants(): Merchant[]
  plans(): Plan[]
  plan(id: string): Plan | undefined
  /** Every open account. */
  accounts(): Account[]
  /** The wallet on screen: the connected wallet's account, else the example one. */
  account(): Account | undefined
  /** Whether the current visitor can sign for `account()`. */
  canSign(): boolean
  /** History, newest first. */
  events(): LedgerEvent[]

  subscribe(planId: string, deposit: bigint): Promise<TxResult>
  grantAgent(grant: AgentGrant): Promise<TxResult>
  revoke(rowId: string): Promise<TxResult>
  addFunds(amount: bigint): Promise<TxResult>
  withdraw(amount: bigint): Promise<TxResult>
  close(): Promise<CloseResult>
  /** Mint test tokens to the connected wallet (testnets only). */
  faucet(amount: bigint): Promise<TxResult>

  /** Charge what is due (a subscription) or `amount` (usage), as the row's spender. */
  charge(rowId: string, amount?: bigint): Promise<TxResult & { amount: bigint }>
  /** Build a transaction the rule must refuse and run the contract on it. Nothing is signed. */
  attempt(rowId: string, attack: AttackKind): Promise<Verdict>

  /** The merchant the connected wallet runs, if any. */
  ownMerchant(): Merchant | undefined
  createMerchant(name: string, plans: NewPlan[]): Promise<{ merchant: Merchant; txHash: string }>
}
