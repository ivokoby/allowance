// The six Allowance transactions. Each function returns a built, UNSIGNED
// transaction: the caller decides how to sign (a browser wallet through CIP-30,
// a mnemonic in Node) and submits it: `await built.sign(); await built.submit()`.
//
// The `*Parts` functions only assemble transaction parts and check nothing, so
// tests can also build transactions the on-chain rules must refuse. The other
// functions check the inputs first and explain what is wrong.

import {
  type Asset,
  type BuiltTx,
  guard,
  mint,
  output,
  type PartEntry,
  type Payer,
  spend,
  toMeshUtxo,
  TxBuilder,
  type UTxO,
  validity,
} from "@meshsdk/core";
import {
  launchParts,
  registerWithdrawalScript,
  SETTINGS_TOKEN_NAME,
  walletCloseParts,
  walletConfigToData,
  walletDepositParts,
  walletMintRedeemer,
  walletSpendParts,
} from "@contracts-library/meshjs";

import { chainTime, paymentKeyHash, quantityOf, withInlineDatumOnly } from "./chain.js";
import { checkProfile, type MerchantProfile, publishProfileParts } from "./directory.js";
import { noticeToData, walletDatumDataFor, walletDatumFor } from "./codec.js";
import { AllowanceError, wrapBuildError } from "./errors.js";
import { availableNow, chargeWindow, nextState } from "./period.js";
import {
  deriveMerchant,
  deriveSubscription,
  type SubscriptionScripts,
  TEST_TOKEN_NAME,
  TEST_TOKEN_SCRIPT,
  testToken,
  unitOf,
  WALLET_LOVELACE,
  WALLET_TOKEN_NAME,
} from "./scripts.js";
import { chargeStatus, loadSubscription, type SubscriptionView } from "./subscriptions.js";
import type { MerchantRef, PeriodState, Plan, SubscriptionRef } from "./types.js";

/** How to build: a TxBuilder with a provider, and who pays (and signs). */
export interface TxContext {
  builder: TxBuilder;
  payer: Payer;
}

/**
 * Validity of the subscribe transaction (ms): time to review and sign it in a
 * wallet. It must stay below the rule's 10-minute anchor limit, and within the
 * network's time horizon (36 h on preprod and mainnet, but only 5 min on a
 * local Yaci devnet: pass a shorter `ttlMs` there).
 */
export const SUBSCRIBE_TTL_MS = 540_000;

/** Never spend UTxOs that carry a datum (notices, or anything else): only plain funds pay. */
const plainFunds = (utxo: { datum?: unknown }) => utxo.datum === undefined;

function fetcherOf(ctx: TxContext) {
  const provider = ctx.builder.provider;
  if (!provider) throw new AllowanceError("INVALID_INPUT", "The TxBuilder needs a provider");
  return provider;
}

const networkIdOf = (ctx: TxContext) => ctx.builder.network.networkId;

const slotLengthOf = (ctx: TxContext) => ctx.builder.network.slotConfig?.slotLength ?? 1000;

/**
 * Build `parts` paid by `ctx.payer`. Public indexers sometimes answer an
 * address query with an empty list for a few seconds right after a block
 * (or from a lagging replica), so a "no UTxOs at all" failure is retried.
 */
export async function buildTx(ctx: TxContext, action: string, parts: PartEntry[]): Promise<BuiltTx> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await ctx.builder.build(parts, { payer: ctx.payer, canSelect: plainFunds });
    } catch (error) {
      const e = error as { code?: unknown; details?: { reason?: unknown } };
      const emptyAnswer = e?.code === "INSUFFICIENT_FUNDS" && e.details?.reason === "noUtxos";
      if (!emptyAnswer || attempt >= NO_UTXO_RETRIES) throw wrapBuildError(action, error);
      await new Promise((resolve) => setTimeout(resolve, NO_UTXO_RETRY_MS));
    }
  }
}

const NO_UTXO_RETRIES = 6;
const NO_UTXO_RETRY_MS = 5_000;
const build = buildTx;

/** The payer's change address and payment key hash. */
export async function payerIdentity(ctx: TxContext): Promise<{ address: string; keyHash: string }> {
  const { changeAddress } = await ctx.builder.readPayer(ctx.payer);
  return { address: changeAddress, keyHash: paymentKeyHash(changeAddress) };
}

// ------------------------------------------------------- T0 · test tokens

/** Mint `amount` units of tUSD (testnet only: anyone may) to the payer, or to `to`. */
export async function mintTestTokens(ctx: TxContext, amount: bigint, to?: string): Promise<BuiltTx> {
  if (!(amount > 0n)) throw new AllowanceError("INVALID_INPUT", "amount must be positive");
  const recipient = to ?? (await payerIdentity(ctx)).address;
  return build(ctx, "mint test tokens", [
    mint.native({ script: TEST_TOKEN_SCRIPT, assets: { [TEST_TOKEN_NAME]: amount } }),
    output({ address: recipient, value: { [unitOf(testToken())]: amount } }),
  ]);
}

// --------------------------------------------------- T1 · merchant onboarding

/**
 * Launch the merchant's Settings instance: its `WalletConfig` makes the payer's
 * key the only member (threshold 1), so only it can charge. Returns the
 * merchant reference to publish with the merchant's plans.
 */
export async function launchMerchant(
  ctx: TxContext,
  options: { profile?: Omit<MerchantProfile, "merchant"> } = {},
): Promise<{ built: BuiltTx; merchant: MerchantRef; profile?: MerchantProfile }> {
  const { utxos, changeAddress } = await ctx.builder.readPayer(ctx.payer);
  const keyHash = paymentKeyHash(changeAddress);
  const seed = utxos.find(plainFunds);
  if (!seed) throw new AllowanceError("INSUFFICIENT_BALANCE", "The merchant wallet has no UTxO to use as a seed");
  const merchant: MerchantRef = {
    keyHash,
    address: changeAddress,
    settingsSeed: { txHash: seed.txHash, outputIndex: seed.outputIndex },
  };
  const { settingsScript } = deriveMerchant(merchant, networkIdOf(ctx));
  const parts = launchParts({
    script: settingsScript,
    seedUtxo: toMeshUtxo(seed),
    datum: {
      current: walletConfigToData({ members: [keyHash], threshold: 1 }),
      next: null,
      nextApply: null,
    },
    applyAuth: { kind: "key", hash: keyHash },
    networkId: networkIdOf(ctx) === 1 ? 1 : 0,
  });
  // Optionally publish the merchant's plans in the same transaction.
  const profile = options.profile ? { ...options.profile, merchant } : undefined;
  if (profile) checkProfile(profile);
  const all = profile ? [...parts, ...publishProfileParts(profile, networkIdOf(ctx))] : parts;
  return { built: await build(ctx, "launch the merchant", all), merchant, profile };
}

/**
 * Publish (or update) a merchant's plans in the directory. Signed by the
 * merchant's key; the payer must be the merchant's address.
 */
export async function publishProfile(ctx: TxContext, profile: MerchantProfile): Promise<BuiltTx> {
  checkProfile(profile);
  const payer = await payerIdentity(ctx);
  if (payer.keyHash !== profile.merchant.keyHash) {
    throw new AllowanceError("WRONG_PAYER", "Only the merchant's own wallet can publish its plans");
  }
  return build(ctx, "publish the merchant's plans", publishProfileParts(profile, networkIdOf(ctx)));
}

/** The merchant's Settings UTxO (read as a reference input by every charge). */
export async function findSettingsUtxo(ctx: TxContext, merchant: MerchantRef): Promise<UTxO> {
  const { settingsAddress, settingsUnit } = deriveMerchant(merchant, networkIdOf(ctx));
  const utxo = (await fetcherOf(ctx).fetchAddressUTxOs(settingsAddress, settingsUnit))[0];
  if (!utxo) throw new AllowanceError("SETTINGS_NOT_FOUND", `The merchant's Settings UTxO is not at ${settingsAddress}`);
  return withInlineDatumOnly(utxo);
}

// -------------------------------------------------------- T2 · subscribe

/**
 * Create a subscription: spend one of the subscriber's UTxOs as the seed, mint
 * the wallet NFT, register the three rules (their `publish` handlers run),
 * lock `deposit` tokens with 3 ADA in the wallet, and leave a notice at the
 * merchant's notice address. Signed by the subscriber (the wallet's admin).
 */
export async function subscribe(
  ctx: TxContext,
  plan: Plan,
  deposit: bigint,
  options: { now?: number; ttlMs?: number } = {},
): Promise<{ built: BuiltTx; ref: SubscriptionRef; scripts: SubscriptionScripts }> {
  const ttlMs = options.ttlMs ?? SUBSCRIBE_TTL_MS;
  if (!(ttlMs > 0 && ttlMs <= SUBSCRIBE_TTL_MS)) {
    throw new AllowanceError("INVALID_INPUT", `ttlMs must be between 1 and ${SUBSCRIBE_TTL_MS} ms`);
  }
  if (!(deposit > 0n)) throw new AllowanceError("INVALID_INPUT", "deposit must be positive");
  const { utxos, changeAddress } = await ctx.builder.readPayer(ctx.payer);
  const admin = paymentKeyHash(changeAddress);
  const seed = utxos.find(plainFunds);
  if (!seed) throw new AllowanceError("INSUFFICIENT_BALANCE", "The wallet has no UTxO to create a subscription from");

  const have = utxos.filter(plainFunds).reduce((sum, u) => sum + (u.value[unitOf(plan.token)] ?? 0n), 0n);
  if (have < deposit) {
    throw new AllowanceError("INSUFFICIENT_BALANCE", `The wallet holds ${have} token units; the deposit needs ${deposit}`);
  }

  // The subscription starts at the beginning of the current slot, from the
  // chain's clock (the rule checks it against the transaction's upper bound).
  const now = options.now ?? (await chainTime(fetcherOf(ctx)));
  const anchor = ctx.builder.timeAt(ctx.builder.slotAt(now));
  const ref: SubscriptionRef = {
    planId: plan.id,
    seed: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    admin,
    anchor,
  };
  const scripts = deriveSubscription(plan, ref, networkIdOf(ctx));
  const parts = subscribeParts(scripts, ref, deposit, seed, { until: anchor + ttlMs });
  return { built: await build(ctx, "subscribe", parts), ref, scripts };
}

/** The parts of a subscribe transaction. */
export function subscribeParts(
  scripts: SubscriptionScripts,
  ref: SubscriptionRef,
  deposit: bigint,
  seed: Parameters<typeof spend.pubKey>[0]["utxo"],
  options: { initialState?: PeriodState; until?: number } = {},
): PartEntry[] {
  const state = options.initialState ?? { period: 0, accSpend: 0n };
  return [
    guard.pubKey({ keyHash: ref.admin }),
    [scripts.limitScript, scripts.allowScript, scripts.depositScript].map(registerWithdrawalScript),
    mint.plutus({
      script: scripts.walletScript,
      redeemer: { data: (tx) => walletMintRedeemer(tx.output("wallet")) },
      assets: { [WALLET_TOKEN_NAME]: 1n },
    }),
    spend.pubKey({ utxo: seed }) as PartEntry,
    output({
      label: "wallet",
      address: scripts.walletAddress,
      value: { lovelace: WALLET_LOVELACE, [scripts.nftUnit]: 1n, [scripts.tokenUnit]: deposit },
      datum: { type: "inline", data: walletDatumDataFor(scripts, state) },
    }),
    output({ address: scripts.noticeAddress, value: {}, datum: { type: "inline", data: noticeToData(ref) } }),
    validity({ until: options.until ?? ref.anchor + SUBSCRIBE_TTL_MS }),
  ];
}

// ---------------------------------------------------------- T3 · charge

/**
 * Charge one period's price. Signed and paid by the merchant, whose wallet
 * must be the plan's merchant address. Refuses (NOT_DUE, INSUFFICIENT_BALANCE,
 * WINDOW_TOO_SHORT) when the rules would.
 */
export async function charge(
  ctx: TxContext,
  plan: Plan,
  ref: SubscriptionRef,
  options: { now?: number; settingsUtxo?: UTxO } = {},
): Promise<{ built: BuiltTx; amount: bigint; state: PeriodState; view: SubscriptionView }> {
  const fetcher = fetcherOf(ctx);
  const payer = await payerIdentity(ctx);
  if (payer.address !== plan.merchant.address) {
    throw new AllowanceError(
      "WRONG_PAYER",
      "Charges must be signed and paid from the merchant's payout address (the recipient allow list checks the change output too)",
    );
  }
  const view = await loadSubscription(fetcher, plan, ref, networkIdOf(ctx));
  const now = options.now ?? (await chainTime(fetcher));
  const status = chargeStatus(view, now, slotLengthOf(ctx));
  if (!status.due) {
    const messages = {
      NOT_STARTED: ["NOT_DUE", "The subscription has not started yet"],
      ALREADY_CHARGED: ["NOT_DUE", "This period is already charged"],
      INSUFFICIENT_BALANCE: ["INSUFFICIENT_BALANCE", "The wallet holds less than one period's price"],
      WINDOW_TOO_SHORT: ["WINDOW_TOO_SHORT", "The period ends too soon; charge in the next one"],
    } as const;
    const [code, message] = messages[status.reason];
    throw new AllowanceError(code, `${message} (next possible at ${new Date(status.nextAt).toISOString()})`);
  }
  const window = chargeWindow(ref.anchor, plan.interval, now, slotLengthOf(ctx))!;
  const state = nextState(ref.anchor, plan.interval, view.state, now, status.amount);
  const settingsUtxo = options.settingsUtxo ?? (await findSettingsUtxo(ctx, plan.merchant));
  const parts = chargeParts({
    view,
    settingsUtxo,
    amount: status.amount,
    state,
    payoutAddress: plan.merchant.address,
    signer: plan.merchant.keyHash,
    ...window,
  });
  return { built: await build(ctx, "charge", parts), amount: status.amount, state, view };
}

/**
 * Charge part of the period's budget: metered use, such as an API that bills
 * an AI agent per request. Several usage charges may land in one period, as
 * long as their sum stays within the price; the rule enforces the same cap.
 */
export async function chargeUsage(
  ctx: TxContext,
  plan: Plan,
  ref: SubscriptionRef,
  amount: bigint,
  options: { now?: number } = {},
): Promise<{ built: BuiltTx; amount: bigint; state: PeriodState; view: SubscriptionView; left: bigint }> {
  if (!(amount > 0n)) throw new AllowanceError("INVALID_INPUT", "amount must be positive");
  const fetcher = fetcherOf(ctx);
  const payer = await payerIdentity(ctx);
  if (payer.address !== plan.merchant.address) {
    throw new AllowanceError("WRONG_PAYER", "Charges must be signed and paid from the merchant's payout address");
  }
  const view = await loadSubscription(fetcher, plan, ref, networkIdOf(ctx));
  const now = options.now ?? (await chainTime(fetcher));
  if (now < ref.anchor) throw new AllowanceError("NOT_DUE", "The subscription has not started yet");
  const available = availableNow(ref.anchor, plan.interval, plan.price, view.state, now);
  if (amount > available) {
    throw new AllowanceError("OVER_LIMIT", `Only ${available} units are left in this period's budget`);
  }
  if (amount > view.balance) throw new AllowanceError("INSUFFICIENT_BALANCE", "The wallet holds less than that");
  const window = chargeWindow(ref.anchor, plan.interval, now, slotLengthOf(ctx));
  if (!window) throw new AllowanceError("WINDOW_TOO_SHORT", "The period ends too soon; charge in the next one");
  const state = nextState(ref.anchor, plan.interval, view.state, now, amount);
  const settingsUtxo = await findSettingsUtxo(ctx, plan.merchant);
  const parts = chargeParts({
    view,
    settingsUtxo,
    amount,
    state,
    payoutAddress: plan.merchant.address,
    signer: plan.merchant.keyHash,
    ...window,
  });
  return { built: await build(ctx, "charge usage", parts), amount, state, view, left: available - amount };
}

/**
 * Build a charge of any `amount`, skipping the checks `charge` makes, so the
 * on-chain rules decide alone. For demonstrations: over the price, the
 * build fails with TX_REJECTED ("the on-chain rules rejected it") because the
 * scripts are evaluated before anything is signed. Nothing is submitted here.
 */
export async function tryCharge(
  ctx: TxContext,
  plan: Plan,
  ref: SubscriptionRef,
  amount: bigint,
  options: { now?: number } = {},
): Promise<BuiltTx> {
  const fetcher = fetcherOf(ctx);
  const view = await loadSubscription(fetcher, plan, ref, networkIdOf(ctx));
  const now = options.now ?? (await chainTime(fetcher));
  const window = chargeWindow(ref.anchor, plan.interval, now, slotLengthOf(ctx));
  if (!window) throw new AllowanceError("WINDOW_TOO_SHORT", "The period ends too soon; try in the next one");
  const state = nextState(ref.anchor, plan.interval, view.state, now, amount);
  const settingsUtxo = await findSettingsUtxo(ctx, plan.merchant);
  return build(
    ctx,
    "charge",
    chargeParts({ view, settingsUtxo, amount, state, payoutAddress: plan.merchant.address, signer: plan.merchant.keyHash, ...window }),
  );
}

/** The parts of a charge, as given: nothing is checked here. */
export function chargeParts(p: {
  view: SubscriptionView;
  settingsUtxo: UTxO;
  amount: bigint;
  state: PeriodState;
  payoutAddress: string;
  signer: string;
  validFrom: number;
  validUntil: number;
  /** Lovelace taken out of the wallet into the payer's change (the rules refuse it; for tests). */
  lovelaceTaken?: bigint;
}): PartEntry[] {
  const { view } = p;
  const changeAmount: Asset[] = view.walletUtxo.output.amount
    .map((a) => {
      let quantity = BigInt(a.quantity);
      if (a.unit === view.scripts.tokenUnit) quantity -= p.amount;
      if (a.unit === "lovelace") quantity -= p.lovelaceTaken ?? 0n;
      return { unit: a.unit, quantity: quantity.toString() };
    })
    .filter((a) => a.quantity !== "0");
  return walletSpendParts({
    script: view.scripts.walletScript,
    walletUtxo: view.walletUtxo,
    settingsUtxo: p.settingsUtxo,
    datum: walletDatumFor(view.scripts, p.state),
    payoutAddress: p.payoutAddress,
    payoutAmount: [{ unit: view.scripts.tokenUnit, quantity: p.amount.toString() }],
    changeAmount,
    signers: [p.signer],
    spenderScripts: [view.scripts.limitScript, view.scripts.allowScript],
    validFrom: p.validFrom,
    validUntil: p.validUntil,
  });
}

// ---------------------------------------------------------- T4 · top up

/** Add `amount` of the plan's token to a subscription. Anyone may pay. */
export async function topUp(
  ctx: TxContext,
  plan: Plan,
  ref: SubscriptionRef,
  amount: bigint,
): Promise<BuiltTx> {
  if (!(amount > 0n)) throw new AllowanceError("INVALID_INPUT", "amount must be positive");
  const view = await loadSubscription(fetcherOf(ctx), plan, ref, networkIdOf(ctx));
  return build(ctx, "top up", topUpParts(view, [{ unit: view.scripts.tokenUnit, quantity: amount.toString() }]));
}

/** The parts of a deposit of `assets`, as given (the deposit rule decides). */
export function topUpParts(view: SubscriptionView, assets: Asset[]): PartEntry[] {
  return walletDepositParts({
    script: view.scripts.walletScript,
    walletUtxo: view.walletUtxo,
    // A deposit must keep the spenders' data exactly as it is.
    datum: walletDatumFor(view.scripts, view.state),
    deposit: assets,
    depositorScripts: [view.scripts.depositScript],
  });
}

// ---------------------------------------------------------- T5 · cancel

/**
 * Close the subscription: burn the NFT, unregister the three rules and send
 * everything (tokens, the wallet's ADA and the rules' deposits) to the
 * subscriber. Only the subscriber (the admin) can sign it.
 */
export async function cancel(
  ctx: TxContext,
  plan: Plan,
  ref: SubscriptionRef,
): Promise<{ built: BuiltTx; tokens: bigint; lovelace: bigint }> {
  const view = await loadSubscription(fetcherOf(ctx), plan, ref, networkIdOf(ctx));
  const built = await build(ctx, "cancel", cancelParts(view));
  return { built, tokens: view.balance, lovelace: view.lovelace };
}

/** The parts of a close, as given. */
export function cancelParts(view: SubscriptionView): PartEntry[] {
  return walletCloseParts({
    script: view.scripts.walletScript,
    walletTokenName: WALLET_TOKEN_NAME,
    walletUtxo: view.walletUtxo,
    admin: { kind: "key", hash: view.ref.admin },
    deregisterScripts: [view.scripts.limitScript, view.scripts.allowScript, view.scripts.depositScript],
  });
}

export { SETTINGS_TOKEN_NAME, quantityOf };
