// Plain data types shared by the SDK, the CLI, the collector and the web app.
// Everything here is JSON-friendly except the bigint amounts.

/** A transaction output reference. */
export interface OutRef {
  txHash: string;
  outputIndex: number;
}

/** A native token: policy id and asset name, both in hex. */
export interface TokenRef {
  policyId: string;
  assetName: string;
}

/**
 * A merchant. Three things that are often one key are separate here:
 *
 * - `keyHash`, the merchant's admin key. It governs the merchant's Settings
 *   instance (contracts-library), signs its directory profile, and its
 *   enterprise address is where accounts leave their notices. It can stay in
 *   cold storage.
 * - `address`, where every payment goes. Any address: a cold wallet, a
 *   multisig, a treasury script.
 * - the charging keys: the `members` of the Settings instance. Hot keys held
 *   by the collector. The merchant replaces them in Settings without any
 *   subscriber signing anything.
 */
export interface MerchantRef {
  /** Payment key hash of the admin key. */
  keyHash: string;
  /** Receives the payments. */
  address: string;
  /** The one-shot seed UTxO that identifies the merchant's Settings instance. */
  settingsSeed: OutRef;
}

/** What a subscriber agrees to: at most `price` of `token` every `interval` ms. */
export interface Plan {
  /** Short identifier, unique per merchant (ASCII, at most 32 bytes). */
  id: string;
  merchant: MerchantRef;
  token: TokenRef;
  /** Token units the merchant may charge per period (`max_spend`). */
  price: bigint;
  /** Period length in ms (`interval`). */
  interval: number;
}

/**
 * Everything that identifies one account: the UTxO its owner spent to create
 * it, the owner's key and the token it holds. Anyone can re-derive the account
 * address and every script hash from it.
 */
export interface AccountRef {
  seed: OutRef;
  /** Payment key hash of the owner. */
  owner: string;
  token: TokenRef;
}

/** Who may charge an allowance. */
export type Spender =
  /** One key: an AI agent, or a merchant with a single key. */
  | { kind: "key"; hash: string }
  /** The members of a Settings instance (a merchant's charging keys). */
  | { kind: "members"; settingsPolicy: string };

/** The part of an allowance that moves: which period was last charged, and how much. */
export interface PeriodState {
  /** End (POSIX ms) of the last charged period; 0 = never charged. */
  period: number;
  /** Token units charged in that period. */
  accSpend: bigint;
}

/**
 * One row of an account's table: `spender` may take at most `maxSpend` of
 * `token` per `interval`, only by paying `recipient`.
 */
export interface Allowance extends PeriodState {
  /** A name for the row (a plan id, an agent's name): 1 to 32 bytes of text. */
  label: string;
  spender: Spender;
  /** The only address payments may go to (bech32). */
  recipient: string;
  token: TokenRef;
  /** Token units per period. */
  maxSpend: bigint;
  /** Period length in ms. */
  interval: number;
  /** Start of the first period (POSIX ms). */
  anchor: number;
}

/** A row to add: its state starts clean and, unless given, it starts now. */
export type NewAllowance = Omit<Allowance, "period" | "accSpend" | "anchor"> & { anchor?: number };

/**
 * The inline datum of the output that pays a charge: which account paid, for
 * which row and which period. A merchant reconciles its income with it.
 */
export interface Receipt {
  /** Script hash of the account. */
  account: string;
  label: string;
  /** End (POSIX ms) of the period the payment belongs to. */
  period: number;
}
