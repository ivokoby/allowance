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
 * A merchant: the key that signs charges and the address that receives them.
 * The merchant's Settings instance (contracts-library) holds
 * `WalletConfig { members: [keyHash], threshold: 1 }`; every subscriber wallet
 * reads it to know who may charge.
 */
export interface MerchantRef {
  /** Payment key hash: the only member allowed to charge. */
  keyHash: string;
  /**
   * Receives the payouts. The recipient allow list checks every output that
   * leaves a wallet, the merchant's change included, so this must also be the
   * address the merchant pays fees from and gets change at.
   */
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
 * Everything that, with the plan, identifies one subscription: the UTxO the
 * subscriber spent to create the wallet, the subscriber's key (the wallet's
 * admin) and the subscription start. Anyone can re-derive the wallet address
 * and every script hash from it.
 */
export interface SubscriptionRef {
  planId: string;
  seed: OutRef;
  /** Payment key hash of the subscriber (wallet admin). */
  admin: string;
  /** Subscription start (POSIX ms): period k is [anchor + k·interval, anchor + (k+1)·interval). */
  anchor: number;
}

/** The `token_period_limit` state stored in the wallet datum. */
export interface PeriodState {
  /** End (POSIX ms) of the last charged period; 0 = never charged. */
  period: number;
  /** Token units charged in that period. */
  accSpend: bigint;
}
