// The Allowance transactions. Each function returns a built, UNSIGNED
// transaction: the caller decides how to sign (a browser wallet through CIP-30,
// a mnemonic in Node) and submits it: `await built.sign(); await built.submit()`.
//
// The `*Parts` functions only assemble transaction parts and check nothing, so
// tests can also build transactions the on-chain rules must refuse. The other
// functions check the inputs first and explain what is wrong.

import {
  type Asset,
  type BuiltTx,
  type Data,
  deserializeDatum,
  guard,
  message,
  minCoin,
  mint,
  output,
  type PartEntry,
  type Payer,
  referenceInput,
  spend,
  toMeshUtxo,
  TxBuilder,
  type UTxO,
  validity,
  withdrawal,
} from "@meshsdk/core";
import {
  applyRedeemer,
  authorizationParts,
  launchParts,
  proposalTiming,
  proposeRedeemer,
  registerWithdrawalScript,
  settingsDatumToData,
  SETTINGS_TOKEN_NAME,
  walletCloseParts,
  walletConfigToData,
  walletDepositParts,
  walletMintRedeemer,
  walletSpendRedeemer,
} from "@contracts-library/meshjs";

import {
  type AccountView,
  chargeStatus,
  findAccounts,
  listNotices,
  listPointers,
  listReceipts,
  loadAccount,
  planSubscriptions,
  sameTerms,
  type SubscriptionView,
} from "./accounts.js";
import { chainTime, paymentKeyHash, quantityOf, withInlineDatumOnly } from "./chain.js";
import {
  accountKey,
  accountRefToData,
  chargeAction,
  type Json,
  manageAction,
  receiptToData,
  walletDatumDataFor,
  walletDatumFor,
} from "./codec.js";
import { checkProfile, type MerchantProfile, publishProfileParts } from "./directory.js";
import { AllowanceError, wrapBuildError } from "./errors.js";
import { availableNow, chargeWindow, nextState } from "./period.js";
import {
  type AccountScripts,
  checkNewAllowance,
  deriveAccount,
  deriveMerchant,
  MAX_ALLOWANCES,
  noticeAddressOf,
  planAllowance,
  SETTINGS_APPLY_DELAY,
  TEST_TOKEN_NAME,
  TEST_TOKEN_SCRIPT,
  testToken,
  unitOf,
  WALLET_TOKEN_NAME,
} from "./scripts.js";
import type { AccountRef, Allowance, MerchantRef, NewAllowance, PeriodState, Plan, TokenRef } from "./types.js";

/** How to build: a TxBuilder with a provider, and who pays (and signs). */
export interface TxContext {
  builder: TxBuilder;
  payer: Payer;
}

/**
 * Validity (ms) of a transaction that adds a row to a table: time to review
 * and sign it in a wallet. It must stay below the rule's 10-minute limit for a
 * new row's start, and within the network's time horizon (36 h on preprod and
 * mainnet, but only 5 min on a local Yaci devnet: pass a shorter `ttlMs` there).
 */
export const GRANT_TTL_MS = 540_000;

/** Lovelace per byte of UTxO the ledger requires (`coinsPerUTxOByte`). */
const COINS_PER_UTXO_BYTE = 4_310;

/** Never spend UTxOs that carry a datum (notices, receipts, pointers): only plain funds pay. */
const plainFunds = (utxo: { datum?: unknown }) => utxo.datum === undefined;

function fetcherOf(ctx: TxContext) {
  const provider = ctx.builder.provider;
  if (!provider) throw new AllowanceError("INVALID_INPUT", "The TxBuilder needs a provider");
  return provider;
}

const networkIdOf = (ctx: TxContext) => ctx.builder.network.networkId;

const slotLengthOf = (ctx: TxContext) => ctx.builder.network.slotConfig?.slotLength ?? 1000;

/** The chain's time, at the start of its slot (what a validity bound keeps exactly). */
async function slotNow(ctx: TxContext, now?: number): Promise<number> {
  return ctx.builder.timeAt(ctx.builder.slotAt(now ?? (await chainTime(fetcherOf(ctx)))));
}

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

// ---------------------------------------------------------- test tokens

/** Mint `amount` units of tUSD (testnet only: anyone may) to the payer, or to `to`. */
export async function mintTestTokens(ctx: TxContext, amount: bigint, to?: string): Promise<BuiltTx> {
  if (!(amount > 0n)) throw new AllowanceError("INVALID_INPUT", "amount must be positive");
  const recipient = to ?? (await payerIdentity(ctx)).address;
  return build(ctx, "mint test tokens", [
    mint.native({ script: TEST_TOKEN_SCRIPT, assets: { [TEST_TOKEN_NAME]: amount } }),
    output({ address: recipient, value: { [unitOf(testToken())]: amount } }),
  ]);
}

// ------------------------------------------------------------- merchant

/**
 * Launch the merchant's Settings instance. The payer's key becomes the admin
 * key; `chargeKeys` (default: the admin key alone) may charge, any one of
 * them; payments go to `payoutAddress` (default: the payer's address).
 * Returns the merchant reference to publish with the merchant's plans.
 */
export async function launchMerchant(
  ctx: TxContext,
  options: {
    profile?: Omit<MerchantProfile, "merchant">;
    payoutAddress?: string;
    chargeKeys?: string[];
  } = {},
): Promise<{ built: BuiltTx; merchant: MerchantRef; profile?: MerchantProfile }> {
  const { utxos, changeAddress } = await ctx.builder.readPayer(ctx.payer);
  const keyHash = paymentKeyHash(changeAddress);
  const seed = utxos.find(plainFunds);
  if (!seed) throw new AllowanceError("INSUFFICIENT_BALANCE", "The merchant wallet has no UTxO to use as a seed");
  const members = options.chargeKeys ?? [keyHash];
  checkChargeKeys(members);
  const merchant: MerchantRef = {
    keyHash,
    address: options.payoutAddress ?? changeAddress,
    settingsSeed: { txHash: seed.txHash, outputIndex: seed.outputIndex },
  };
  const { settingsScript } = deriveMerchant(merchant, networkIdOf(ctx));
  const parts = launchParts({
    script: settingsScript,
    seedUtxo: toMeshUtxo(seed),
    datum: {
      current: walletConfigToData({ members, threshold: 1 }),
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
 * merchant's admin key.
 */
export async function publishProfile(ctx: TxContext, profile: MerchantProfile): Promise<BuiltTx> {
  checkProfile(profile);
  const payer = await payerIdentity(ctx);
  if (payer.keyHash !== profile.merchant.keyHash) {
    throw new AllowanceError("WRONG_PAYER", "Only the merchant's admin wallet can publish its plans");
  }
  return build(ctx, "publish the merchant's plans", publishProfileParts(profile, networkIdOf(ctx)));
}

/** The merchant's Settings UTxO (read as a reference input by every subscription charge). */
export async function findSettingsUtxo(
  ctx: TxContext,
  merchant: Pick<MerchantRef, "keyHash" | "settingsSeed">,
): Promise<UTxO> {
  const { settingsAddress, settingsUnit } = deriveMerchant(merchant, networkIdOf(ctx));
  const utxo = (await fetcherOf(ctx).fetchAddressUTxOs(settingsAddress, settingsUnit))[0];
  if (!utxo) throw new AllowanceError("SETTINGS_NOT_FOUND", `The merchant's Settings UTxO is not at ${settingsAddress}`);
  return withInlineDatumOnly(utxo);
}

/** Who may charge for a merchant right now, and the change waiting to be applied, if any. */
export interface ChargeKeys {
  /** Key hashes allowed to charge. */
  members: string[];
  /** How many of them must sign a charge. */
  threshold: number;
  /** A proposed replacement, usable once the chain reaches `applyAt`. */
  pending?: { members: string[]; threshold: number; applyAt: number };
  utxo: UTxO;
}

function decodeWalletConfig(j: Json | undefined): { members: string[]; threshold: number } {
  const [members, threshold] = j?.fields ?? [];
  if (!Array.isArray(members?.list) || threshold?.int === undefined) throw new Error("not a wallet config");
  return {
    members: members.list.map((m) => {
      if (typeof m.bytes !== "string") throw new Error("not a key hash");
      return m.bytes;
    }),
    threshold: Number(threshold.int),
  };
}

const isSome = (j: Json | undefined) => Number(j?.constructor) === 0;

/** Read a merchant's charging keys from its Settings UTxO. */
export async function readChargeKeys(
  ctx: TxContext,
  merchant: Pick<MerchantRef, "keyHash" | "settingsSeed">,
): Promise<ChargeKeys> {
  const utxo = await findSettingsUtxo(ctx, merchant);
  try {
    const j = deserializeDatum<Json>(utxo.output.plutusData ?? "");
    const [current, next, nextApply] = j.fields ?? [];
    const keys: ChargeKeys = { ...decodeWalletConfig(current), utxo };
    if (isSome(next) && isSome(nextApply)) {
      keys.pending = { ...decodeWalletConfig(next!.fields?.[0]), applyAt: Number(nextApply!.fields?.[0]?.int) };
    }
    return keys;
  } catch (error) {
    throw new AllowanceError("SETTINGS_NOT_FOUND", `The merchant's Settings datum cannot be read: ${(error as Error).message}`);
  }
}

/**
 * One step of the Settings instance: spend it and write `datum` back, signed
 * by the admin key. The validator lets the output gain lovelace (and nothing
 * else), which a longer list of keys needs: the difference comes from the payer.
 */
function settingsStep(p: {
  script: Parameters<typeof spend.plutus>[0]["script"];
  utxo: UTxO;
  datum: Parameters<typeof settingsDatumToData>[0];
  redeemer: (outputIndex: number) => Data;
  admin: string;
}): PartEntry[] {
  const data = settingsDatumToData(p.datum);
  const others = p.utxo.output.amount.filter((a) => a.unit !== "lovelace");
  const have = quantityOf(p.utxo, "lovelace");
  const need = minCoin(
    output({ address: p.utxo.output.address, value: [{ unit: "lovelace", quantity: have.toString() }, ...others], datum: { type: "inline", data } }),
    { coinsPerUtxoSize: COINS_PER_UTXO_BYTE },
  );
  const lovelace = have > need ? have : ((need + 99_999n) / 100_000n) * 100_000n;
  return [
    authorizationParts({ kind: "key", hash: p.admin }, undefined),
    spend.plutus({ utxo: p.utxo, script: p.script, redeemer: { data: (tx) => p.redeemer(tx.output("settings")) } }),
    output({
      label: "settings",
      address: p.utxo.output.address,
      value: [{ unit: "lovelace", quantity: lovelace.toString() }, ...others],
      datum: { type: "inline", data },
    }),
  ];
}

function checkChargeKeys(members: string[]) {
  if (members.length < 1 || members.length > 8 || members.some((m) => !/^[0-9a-f]{56}$/.test(m))) {
    throw new AllowanceError("INVALID_INPUT", "Give 1 to 8 charging keys, each a payment key hash");
  }
  if (new Set(members).size !== members.length) throw new AllowanceError("INVALID_INPUT", "A charging key is repeated");
}

/**
 * Step 1 of replacing a merchant's charging keys: propose the new list. Signed
 * by the admin key. No subscriber signs anything: every subscription names the
 * Settings instance, not the keys in it.
 */
export async function proposeChargeKeys(
  ctx: TxContext,
  merchant: Pick<MerchantRef, "keyHash" | "settingsSeed">,
  members: string[],
  options: { ttlMs?: number } = {},
): Promise<{ built: BuiltTx; applyAt: number }> {
  checkChargeKeys(members);
  const keys = await readChargeKeys(ctx, merchant);
  const validFrom = await slotNow(ctx);
  const ttlMs = options.ttlMs ?? 180_000;
  const timing = proposalTiming({ validFrom, ttlMs, applyDelay: SETTINGS_APPLY_DELAY });
  const parts = [
    ...settingsStep({
      script: deriveMerchant(merchant, networkIdOf(ctx)).settingsScript,
      utxo: keys.utxo,
      datum: {
        current: walletConfigToData({ members: keys.members, threshold: keys.threshold }),
        next: walletConfigToData({ members, threshold: 1 }),
        nextApply: timing.nextApply,
      },
      redeemer: proposeRedeemer,
      admin: merchant.keyHash,
    }),
    validity({ from: validFrom, until: timing.untilMs }),
  ];
  return {
    built: await build(ctx, "propose the new charging keys", parts),
    applyAt: timing.nextApply,
  };
}

/**
 * Step 2: apply the proposed charging keys, once the chain has reached the
 * proposal's `applyAt`. From this transaction on, the old keys cannot charge.
 */
export async function applyChargeKeys(
  ctx: TxContext,
  merchant: Pick<MerchantRef, "keyHash" | "settingsSeed">,
): Promise<BuiltTx> {
  const keys = await readChargeKeys(ctx, merchant);
  if (!keys.pending) throw new AllowanceError("INVALID_INPUT", "There is no proposed change to apply");
  const validFrom = await slotNow(ctx);
  if (validFrom < keys.pending.applyAt) {
    throw new AllowanceError("NOT_DUE", `The change can be applied from ${new Date(keys.pending.applyAt).toISOString()}`);
  }
  const parts = [
    ...settingsStep({
      script: deriveMerchant(merchant, networkIdOf(ctx)).settingsScript,
      utxo: keys.utxo,
      datum: {
        current: walletConfigToData({ members: keys.pending.members, threshold: keys.pending.threshold }),
        next: null,
        nextApply: null,
      },
      redeemer: applyRedeemer,
      admin: merchant.keyHash,
    }),
    validity({ from: validFrom }),
  ];
  return build(ctx, "apply the new charging keys", parts);
}

// ------------------------------------------------------- account: create


/**
 * Lovelace an account UTxO must hold for `rows`. Computed for the largest
 * state each row can reach, so a charge (which makes the datum a few bytes
 * bigger) never needs to bring lovelace along. Rounded up to 0.1 ADA.
 */
export function accountMinLovelace(scripts: AccountScripts, rows: Allowance[]): bigint {
  const widest = rows.map((row) => ({
    ...row,
    period: 9_999_999_999_999,
    accSpend: row.maxSpend > row.accSpend ? row.maxSpend : row.accSpend,
  }));
  const min = minCoin(
    output({
      address: scripts.accountAddress,
      value: { [scripts.nftUnit]: 1n, [scripts.tokenUnit]: 2n ** 62n },
      datum: { type: "inline", data: walletDatumDataFor(scripts, widest) },
    }),
    { coinsPerUtxoSize: COINS_PER_UTXO_BYTE },
  );
  return ((min + 99_999n) / 100_000n) * 100_000n + 100_000n;
}

const freshRow = (row: NewAllowance, anchor: number): Allowance => ({
  ...row,
  anchor: row.anchor ?? anchor,
  period: 0,
  accSpend: 0n,
});

function checkTtl(ttlMs: number) {
  if (!(ttlMs > 0 && ttlMs <= GRANT_TTL_MS)) {
    throw new AllowanceError("INVALID_INPUT", `ttlMs must be between 1 and ${GRANT_TTL_MS} ms`);
  }
}

/** One notice per merchant admin key, leaving out those that already have one for this account. */
async function noticesFor(ctx: TxContext, ref: AccountRef, notify: string[], isNew: boolean): Promise<PartEntry[]> {
  const parts: PartEntry[] = [];
  for (const keyHash of new Set(notify)) {
    if (!isNew) {
      try {
        const known = await listNotices(fetcherOf(ctx), { keyHash }, networkIdOf(ctx));
        if (known.some((n) => accountKey(n) === accountKey(ref))) continue;
      } catch {
        // could not check: leave a notice anyway
      }
    }
    parts.push(noticePart(ref, keyHash, networkIdOf(ctx)));
  }
  return parts;
}

/** The output that tells a merchant about an account. */
export function noticePart(ref: AccountRef, merchantKeyHash: string, networkId: number): PartEntry {
  return output({
    address: noticeAddressOf(merchantKeyHash, networkId),
    value: {},
    datum: { type: "inline", data: accountRefToData(ref) },
  });
}

/**
 * Open an account: spend one of the owner's UTxOs as the seed, mint the
 * account NFT, register its two rules (their `publish` handlers run), lock
 * `deposit` tokens in it with its first allowances, and leave a pointer at the
 * owner's pointer address so the account can be found from any device.
 * `notify` lists the admin keys of the merchants to tell about it.
 */
export async function openAccount(
  ctx: TxContext,
  options: {
    token: TokenRef;
    deposit?: bigint;
    allowances?: NewAllowance[];
    notify?: string[];
    now?: number;
    ttlMs?: number;
  },
): Promise<{ built: BuiltTx; ref: AccountRef; scripts: AccountScripts; rows: Allowance[] }> {
  const ttlMs = options.ttlMs ?? GRANT_TTL_MS;
  checkTtl(ttlMs);
  const deposit = options.deposit ?? 0n;
  if (deposit < 0n) throw new AllowanceError("INVALID_INPUT", "deposit cannot be negative");
  const entries = options.allowances ?? [];
  entries.forEach(checkNewAllowance);
  if (entries.length > MAX_ALLOWANCES) throw new AllowanceError("INVALID_INPUT", `An account holds at most ${MAX_ALLOWANCES} allowances`);

  const { utxos, changeAddress } = await ctx.builder.readPayer(ctx.payer);
  const owner = paymentKeyHash(changeAddress);
  const seed = utxos.find(plainFunds);
  if (!seed) throw new AllowanceError("INSUFFICIENT_BALANCE", "The wallet has no UTxO to create an account from");
  const have = utxos.filter(plainFunds).reduce((sum, u) => sum + (u.value[unitOf(options.token)] ?? 0n), 0n);
  if (have < deposit) {
    throw new AllowanceError("INSUFFICIENT_BALANCE", `The wallet holds ${have} token units; the deposit needs ${deposit}`);
  }

  // New rows start at the beginning of the current slot, from the chain's
  // clock (the rule checks it against the transaction's upper bound).
  const anchor = await slotNow(ctx, options.now);
  const rows = entries.map((row) => freshRow(row, anchor));
  const ref: AccountRef = { seed: { txHash: seed.txHash, outputIndex: seed.outputIndex }, owner, token: options.token };
  const scripts = deriveAccount(ref, networkIdOf(ctx));
  const parts = [
    ...openAccountParts(scripts, ref, rows, deposit, seed, { until: anchor + ttlMs }),
    ...(await noticesFor(ctx, ref, options.notify ?? [], true)),
  ];
  return { built: await build(ctx, "open the account", parts), ref, scripts, rows };
}

/** The parts that open an account, as given: nothing is checked here. */
export function openAccountParts(
  scripts: AccountScripts,
  ref: AccountRef,
  rows: Allowance[],
  deposit: bigint,
  seed: Parameters<typeof spend.pubKey>[0]["utxo"],
  options: { until: number },
): PartEntry[] {
  const value: Record<string, bigint> = { lovelace: accountMinLovelace(scripts, rows), [scripts.nftUnit]: 1n };
  if (deposit > 0n) value[scripts.tokenUnit] = deposit;
  return [
    guard.pubKey({ keyHash: ref.owner }),
    [scripts.rulesScript, scripts.depositScript].map(registerWithdrawalScript),
    mint.plutus({
      script: scripts.accountScript,
      redeemer: { data: (tx) => walletMintRedeemer(tx.output("wallet")) },
      assets: { [WALLET_TOKEN_NAME]: 1n },
    }),
    spend.pubKey({ utxo: seed }) as PartEntry,
    output({
      label: "wallet",
      address: scripts.accountAddress,
      value,
      datum: { type: "inline", data: walletDatumDataFor(scripts, rows) },
    }),
    // The pointer: only the owner can spend it, and it comes back on close.
    output({ address: scripts.pointerAddress, value: {}, datum: { type: "inline", data: accountRefToData(ref) } }),
    validity({ until: options.until }),
  ];
}

// ------------------------------------------------- account: owner actions

/** The account UTxO's assets with its lovelace and token balance replaced. */
function accountValue(view: AccountView, lovelace: bigint, tokens: bigint): Asset[] {
  const others = view.utxo.output.amount.filter((a) => a.unit !== "lovelace" && a.unit !== view.scripts.tokenUnit);
  const value: Asset[] = [{ unit: "lovelace", quantity: lovelace.toString() }, ...others];
  if (tokens > 0n) value.push({ unit: view.scripts.tokenUnit, quantity: tokens.toString() });
  return value;
}

/**
 * The parts of an owner's `Manage` spend, as given: the account continues with
 * `rows`, `lovelace` and `tokens` (defaults: what it has now).
 */
export function manageParts(p: {
  view: AccountView;
  rows: Allowance[];
  lovelace?: bigint;
  tokens?: bigint;
  /** Upper validity bound; needed when a row is added. */
  until?: number;
  /** Who signs as the owner (default: the account's owner). */
  signer?: string;
}): PartEntry[] {
  const { view } = p;
  return [
    guard.pubKey({ keyHash: p.signer ?? view.ref.owner }),
    withdrawal.plutus({ script: view.scripts.rulesScript, redeemer: { data: manageAction() }, amount: 0n }),
    p.until !== undefined && validity({ until: p.until }),
    spend.plutus({ utxo: view.utxo, script: view.scripts.accountScript, redeemer: { data: walletSpendRedeemer() } }),
    output({
      label: "wallet",
      address: view.utxo.output.address,
      value: accountValue(view, p.lovelace ?? view.lovelace, p.tokens ?? view.balance),
      datum: { type: "inline", data: walletDatumDataFor(view.scripts, p.rows) },
    }),
  ];
}

async function ownedAccount(ctx: TxContext, ref: AccountRef): Promise<AccountView> {
  const payer = await payerIdentity(ctx);
  if (payer.keyHash !== ref.owner) throw new AllowanceError("WRONG_PAYER", "Only the account's owner can do this");
  return loadAccount(fetcherOf(ctx), ref, networkIdOf(ctx));
}

/**
 * Add allowances to an account. One signature by the owner; no new deposits,
 * no new scripts. Each new row starts now unless it names a later `anchor`.
 */
export async function addAllowances(
  ctx: TxContext,
  ref: AccountRef,
  entries: NewAllowance[],
  options: { notify?: string[]; now?: number; ttlMs?: number } = {},
): Promise<{ built: BuiltTx; rows: Allowance[]; view: AccountView }> {
  const ttlMs = options.ttlMs ?? GRANT_TTL_MS;
  checkTtl(ttlMs);
  if (entries.length === 0) throw new AllowanceError("INVALID_INPUT", "Nothing to add");
  entries.forEach(checkNewAllowance);
  const view = await ownedAccount(ctx, ref);
  for (const entry of entries) {
    if (unitOf(entry.token) !== view.scripts.tokenUnit) {
      throw new AllowanceError("INVALID_INPUT", "This account holds another token than the one the allowance is in");
    }
    if (view.allowances.some((row) => sameTerms(row, entry))) {
      throw new AllowanceError("ALREADY_SUBSCRIBED", `The account already has the allowance "${entry.label}"`);
    }
  }
  if (view.allowances.length + entries.length > MAX_ALLOWANCES) {
    throw new AllowanceError("INVALID_INPUT", `An account holds at most ${MAX_ALLOWANCES} allowances`);
  }
  const anchor = await slotNow(ctx, options.now);
  const rows = [...view.allowances, ...entries.map((row) => freshRow(row, anchor))];
  // A bigger table needs a bigger UTxO: the owner brings the difference.
  const min = accountMinLovelace(view.scripts, rows);
  const parts = [
    ...manageParts({ view, rows, lovelace: view.lovelace > min ? view.lovelace : min, until: anchor + ttlMs }),
    ...(await noticesFor(ctx, ref, options.notify ?? [], false)),
  ];
  return { built: await build(ctx, "add the allowance", parts), rows, view };
}

/**
 * Remove rows from an account's table (cancel a subscription, revoke an
 * agent). The lovelace those rows needed goes back to the owner.
 */
export async function removeAllowances(
  ctx: TxContext,
  ref: AccountRef,
  indexes: number[],
): Promise<{ built: BuiltTx; rows: Allowance[]; view: AccountView }> {
  const view = await ownedAccount(ctx, ref);
  if (indexes.length === 0 || indexes.some((i) => !Number.isInteger(i) || i < 0 || i >= view.allowances.length)) {
    throw new AllowanceError("ALLOWANCE_NOT_FOUND", "The account has no such allowance");
  }
  const rows = view.allowances.filter((_, i) => !indexes.includes(i));
  const min = accountMinLovelace(view.scripts, rows);
  const parts = manageParts({ view, rows, lovelace: view.lovelace < min ? view.lovelace : min });
  return { built: await build(ctx, "remove the allowance", parts), rows, view };
}

/** Take `amount` of the token out of the account, back to its owner. */
export async function withdraw(ctx: TxContext, ref: AccountRef, amount: bigint): Promise<BuiltTx> {
  if (!(amount > 0n)) throw new AllowanceError("INVALID_INPUT", "amount must be positive");
  const view = await ownedAccount(ctx, ref);
  if (amount > view.balance) throw new AllowanceError("INSUFFICIENT_BALANCE", `The account holds ${view.balance} units`);
  return build(ctx, "withdraw", manageParts({ view, rows: view.allowances, tokens: view.balance - amount }));
}

/** Add `amount` of the account's token to it. Anyone may pay. */
export async function deposit(ctx: TxContext, ref: AccountRef, amount: bigint): Promise<BuiltTx> {
  if (!(amount > 0n)) throw new AllowanceError("INVALID_INPUT", "amount must be positive");
  const view = await loadAccount(fetcherOf(ctx), ref, networkIdOf(ctx));
  return build(ctx, "add funds", depositParts(view, [{ unit: view.scripts.tokenUnit, quantity: amount.toString() }]));
}

/** The parts of a deposit of `assets`, as given (the deposit rule decides). */
export function depositParts(view: AccountView, assets: Asset[]): PartEntry[] {
  return walletDepositParts({
    script: view.scripts.accountScript,
    walletUtxo: view.utxo,
    // A deposit must keep the table exactly as it is.
    datum: walletDatumFor(view.scripts, view.allowances),
    deposit: assets,
    depositorScripts: [view.scripts.depositScript],
  });
}

/**
 * Close the account: burn the NFT, unregister its two rules and send
 * everything (tokens, the account's ADA, the rules' deposits and the pointer)
 * to the owner. Only the owner can sign it.
 */
export async function closeAccount(
  ctx: TxContext,
  ref: AccountRef,
): Promise<{ built: BuiltTx; tokens: bigint; lovelace: bigint }> {
  const view = await ownedAccount(ctx, ref);
  let pointers: UTxO[] = [];
  try {
    pointers = (await listPointers(fetcherOf(ctx), ref.owner, networkIdOf(ctx)))
      .filter((p) => accountKey(p.ref) === accountKey(ref))
      .map((p) => withInlineDatumOnly(p.utxo));
  } catch {
    // the pointer stays; the owner can still recover it later
  }
  const built = await build(ctx, "close the account", closeAccountParts(view, pointers));
  return { built, tokens: view.balance, lovelace: view.lovelace };
}

/** The parts of a close, as given. */
export function closeAccountParts(view: AccountView, pointers: UTxO[] = []): PartEntry[] {
  return [
    ...walletCloseParts({
      script: view.scripts.accountScript,
      walletTokenName: WALLET_TOKEN_NAME,
      walletUtxo: view.utxo,
      admin: { kind: "key", hash: view.ref.owner },
      deregisterScripts: [view.scripts.rulesScript, view.scripts.depositScript],
    }),
    ...pointers.map((utxo) => spend.native({ utxo, script: view.scripts.pointerScript }) as PartEntry),
  ];
}

// ------------------------------------------------------------ subscribe

/** The payer's open accounts that hold `token`. */
export async function myAccounts(ctx: TxContext, token?: TokenRef): Promise<AccountView[]> {
  const { keyHash } = await payerIdentity(ctx);
  const accounts = await findAccounts(fetcherOf(ctx), keyHash, networkIdOf(ctx));
  return token ? accounts.filter((a) => a.scripts.tokenUnit === unitOf(token)) : accounts;
}

/**
 * Subscribe the payer to `plan`. With an account in the plan's token, this
 * adds one row to it: one signature, nothing else to pay for. Without one, it
 * opens the account with `deposit` tokens and the subscription in a single
 * transaction. Either way the merchant gets a notice.
 */
export async function subscribe(
  ctx: TxContext,
  plan: Plan,
  options: { deposit?: bigint; account?: AccountRef; now?: number; ttlMs?: number } = {},
): Promise<{ built: BuiltTx; ref: AccountRef; scripts: AccountScripts; opened: boolean; row: Allowance }> {
  const entry = planAllowance(plan, networkIdOf(ctx));
  const notify = [plan.merchant.keyHash];
  const account = options.account ?? (await myAccounts(ctx, plan.token))[0]?.ref;
  if (!account) {
    const opened = await openAccount(ctx, {
      token: plan.token,
      deposit: options.deposit,
      allowances: [entry],
      notify,
      now: options.now,
      ttlMs: options.ttlMs,
    });
    return { built: opened.built, ref: opened.ref, scripts: opened.scripts, opened: true, row: opened.rows[0]! };
  }
  const added = await addAllowances(ctx, account, [entry], { notify, now: options.now, ttlMs: options.ttlMs });
  return {
    built: added.built,
    ref: account,
    scripts: added.view.scripts,
    opened: false,
    row: added.rows[added.rows.length - 1]!,
  };
}

/** Cancel the payer's subscription to `plan` in `ref`: remove its row. */
export async function unsubscribe(ctx: TxContext, plan: Plan, ref: AccountRef): Promise<BuiltTx> {
  const view = await loadAccount(fetcherOf(ctx), ref, networkIdOf(ctx));
  const indexes = planSubscriptions(view, plan, networkIdOf(ctx)).map((s) => s.index);
  if (indexes.length === 0) throw new AllowanceError("ALLOWANCE_NOT_FOUND", `The account is not subscribed to "${plan.id}"`);
  return (await removeAllowances(ctx, ref, indexes)).built;
}

// --------------------------------------------------------------- charge

/**
 * The parts of a charge of row `index`, as given: nothing is checked here.
 * `amount` leaves the account and is paid to the row's recipient with the
 * receipt of the period; the row's state becomes `state`.
 */
export function chargeParts(p: {
  view: AccountView;
  index: number;
  amount: bigint;
  state: PeriodState;
  /** Key hashes that sign as the row's spender. */
  signers: string[];
  /** The merchant's Settings UTxO, for a row charged by its members. */
  settingsUtxo?: UTxO;
  validFrom: number;
  validUntil: number;
  /** Pay this address instead of the row's recipient (the rule refuses it; for tests). */
  payTo?: string;
  /** Write this table instead of the honest one (for tests). */
  rows?: Allowance[];
  /** Lovelace taken out of the account into the payer's change (the rule refuses it; for tests). */
  lovelaceTaken?: bigint;
}): PartEntry[] {
  const { view } = p;
  const row = view.allowances[p.index]!;
  const rows = p.rows ?? view.allowances.map((r, i) => (i === p.index ? { ...r, ...p.state } : r));
  return [
    p.signers.map((keyHash) => guard.pubKey({ keyHash })),
    withdrawal.plutus({ script: view.scripts.rulesScript, redeemer: { data: chargeAction(p.index) }, amount: 0n }),
    validity({ from: p.validFrom, until: p.validUntil }),
    spend.plutus({ utxo: view.utxo, script: view.scripts.accountScript, redeemer: { data: walletSpendRedeemer() } }),
    p.settingsUtxo !== undefined && referenceInput({ utxo: p.settingsUtxo }),
    // The payment, tagged with its receipt: account, row and period.
    output({
      address: p.payTo ?? row.recipient,
      value: [{ unit: view.scripts.tokenUnit, quantity: p.amount.toString() }],
      datum: {
        type: "inline",
        data: receiptToData({ account: view.scripts.accountHash, label: row.label, period: p.state.period }),
      },
    }),
    output({
      label: "wallet",
      address: view.utxo.output.address,
      value: accountValue(view, view.lovelace - (p.lovelaceTaken ?? 0n), view.balance - p.amount),
      datum: { type: "inline", data: walletDatumDataFor(view.scripts, rows) },
    }),
    // A CIP-20 note, so explorers and bookkeeping tools show what was paid.
    message({ text: [`Allowance: ${row.label}`, `period ending ${new Date(p.state.period).toISOString()}`] }),
  ];
}

/** What the row's spender must bring to charge it: its signers and, for a merchant, its Settings UTxO. */
async function spenderWitness(
  ctx: TxContext,
  row: Allowance,
  options: { settingsUtxo?: UTxO; merchant?: Pick<MerchantRef, "keyHash" | "settingsSeed"> },
): Promise<{ signers: string[]; settingsUtxo?: UTxO }> {
  if (row.spender.kind === "key") return { signers: [row.spender.hash] };
  const payer = await payerIdentity(ctx);
  let settingsUtxo = options.settingsUtxo;
  if (!settingsUtxo) {
    if (!options.merchant) throw new AllowanceError("SETTINGS_NOT_FOUND", "This allowance is charged by a merchant: give the merchant");
    const keys = await readChargeKeys(ctx, options.merchant);
    if (!keys.members.includes(payer.keyHash)) {
      throw new AllowanceError("WRONG_PAYER", "This wallet's key is not one of the merchant's charging keys");
    }
    settingsUtxo = keys.utxo;
  }
  return { signers: [payer.keyHash], settingsUtxo };
}

/**
 * Charge one period's price of a subscription. Signed by one of the merchant's
 * charging keys, which also pays the fee; the payment goes to the merchant's
 * payout address. Refuses (NOT_DUE, INSUFFICIENT_BALANCE, WINDOW_TOO_SHORT)
 * when the rule would.
 */
export async function charge(
  ctx: TxContext,
  plan: Plan,
  ref: AccountRef,
  options: { now?: number; settingsUtxo?: UTxO; anchor?: number } = {},
): Promise<{ built: BuiltTx; amount: bigint; state: PeriodState; subscription: SubscriptionView }> {
  const fetcher = fetcherOf(ctx);
  const view = await loadAccount(fetcher, ref, networkIdOf(ctx));
  const now = options.now ?? (await chainTime(fetcher));
  const candidates = planSubscriptions(view, plan, networkIdOf(ctx)).filter(
    (s) => options.anchor === undefined || s.row.anchor === options.anchor,
  );
  if (candidates.length === 0) throw new AllowanceError("ALLOWANCE_NOT_FOUND", `The account is not subscribed to "${plan.id}"`);
  const subscription =
    candidates.find((s) => chargeStatus(s.row, view.balance, now, slotLengthOf(ctx)).due) ?? candidates[0]!;
  const { row, index } = subscription;
  const witness = await spenderWitness(ctx, row, { settingsUtxo: options.settingsUtxo, merchant: plan.merchant });
  const status = chargeStatus(row, view.balance, now, slotLengthOf(ctx));
  if (!status.due) {
    const messages = {
      NOT_STARTED: ["NOT_DUE", "The subscription has not started yet"],
      ALREADY_CHARGED: ["NOT_DUE", "This period is already charged"],
      INSUFFICIENT_BALANCE: ["INSUFFICIENT_BALANCE", "The account holds less than one period's price"],
      WINDOW_TOO_SHORT: ["WINDOW_TOO_SHORT", "The period ends too soon; charge in the next one"],
    } as const;
    const [code, text] = messages[status.reason];
    throw new AllowanceError(code, `${text} (next possible at ${new Date(status.nextAt).toISOString()})`);
  }
  const window = chargeWindow(row.anchor, row.interval, now, slotLengthOf(ctx))!;
  const state = nextState(row.anchor, row.interval, row, now, status.amount);
  const parts = chargeParts({ view, index, amount: status.amount, state, ...witness, ...window });
  return { built: await build(ctx, "charge", parts), amount: status.amount, state, subscription };
}

/** Find a row by its position or its label. */
function selectRow(view: AccountView, select: { index: number } | { label: string }): number {
  const index = "index" in select ? select.index : view.allowances.findIndex((row) => row.label === select.label);
  if (!Number.isInteger(index) || index < 0 || index >= view.allowances.length) {
    throw new AllowanceError("ALLOWANCE_NOT_FOUND", "The account has no such allowance");
  }
  return index;
}

/**
 * Charge part of a row's budget: metered use, such as an API that bills an AI
 * agent per request. Several charges may land in one period, as long as their
 * sum stays within the budget; the rule enforces the same cap.
 *
 * For a row whose spender is a key, that key must sign, and anyone may pay the
 * fee: a provider can build and pay the transaction and have the agent
 * co-sign it (`built.sign({ signers: [agent, provider] })`).
 */
export async function chargeUsage(
  ctx: TxContext,
  ref: AccountRef,
  select: { index: number } | { label: string },
  amount: bigint,
  options: { now?: number; settingsUtxo?: UTxO; merchant?: Pick<MerchantRef, "keyHash" | "settingsSeed"> } = {},
): Promise<{ built: BuiltTx; amount: bigint; state: PeriodState; view: AccountView; index: number; left: bigint }> {
  if (!(amount > 0n)) throw new AllowanceError("INVALID_INPUT", "amount must be positive");
  const fetcher = fetcherOf(ctx);
  const view = await loadAccount(fetcher, ref, networkIdOf(ctx));
  const index = selectRow(view, select);
  const row = view.allowances[index]!;
  const now = options.now ?? (await chainTime(fetcher));
  if (now < row.anchor) throw new AllowanceError("NOT_DUE", "The allowance has not started yet");
  const available = availableNow(row.anchor, row.interval, row.maxSpend, row, now);
  if (amount > available) {
    throw new AllowanceError("OVER_LIMIT", `Only ${available} units are left in this period's budget`);
  }
  if (amount > view.balance) throw new AllowanceError("INSUFFICIENT_BALANCE", "The account holds less than that");
  const window = chargeWindow(row.anchor, row.interval, now, slotLengthOf(ctx));
  if (!window) throw new AllowanceError("WINDOW_TOO_SHORT", "The period ends too soon; charge in the next one");
  const state = nextState(row.anchor, row.interval, row, now, amount);
  const witness = await spenderWitness(ctx, row, options);
  const parts = chargeParts({ view, index, amount, state, ...witness, ...window });
  return { built: await build(ctx, "charge", parts), amount, state, view, index, left: available - amount };
}

/**
 * Build a charge of any `amount`, skipping the checks `charge` makes, so the
 * on-chain rule decides alone. For demonstrations: over the budget, the build
 * fails with TX_REJECTED ("the on-chain rules rejected it") because the
 * scripts are evaluated before anything is signed. Nothing is submitted here.
 */
export async function tryCharge(
  ctx: TxContext,
  ref: AccountRef,
  select: { index: number } | { label: string },
  amount: bigint,
  options: { now?: number; settingsUtxo?: UTxO; merchant?: Pick<MerchantRef, "keyHash" | "settingsSeed"> } = {},
): Promise<BuiltTx> {
  const fetcher = fetcherOf(ctx);
  const view = await loadAccount(fetcher, ref, networkIdOf(ctx));
  const index = selectRow(view, select);
  const row = view.allowances[index]!;
  const now = options.now ?? (await chainTime(fetcher));
  const window = chargeWindow(row.anchor, row.interval, now, slotLengthOf(ctx));
  if (!window) throw new AllowanceError("WINDOW_TOO_SHORT", "The period ends too soon; try in the next one");
  const state = nextState(row.anchor, row.interval, row, now, amount);
  let witness: { signers: string[]; settingsUtxo?: UTxO };
  if (row.spender.kind === "key") witness = { signers: [row.spender.hash] };
  else {
    const settingsUtxo = options.settingsUtxo ?? (options.merchant ? await findSettingsUtxo(ctx, options.merchant) : undefined);
    witness = { signers: [(await payerIdentity(ctx)).keyHash], settingsUtxo };
  }
  return build(ctx, "charge", chargeParts({ view, index, amount, state, ...witness, ...window }));
}

// -------------------------------------------------------------- receipts

/**
 * Gather the payments received at the payer's address into plain funds: each
 * payment arrives as its own UTxO carrying a receipt, with the ADA the ledger
 * requires. At most `limit` per transaction.
 */
export async function sweepReceipts(
  ctx: TxContext,
  options: { limit?: number } = {},
): Promise<{ built: BuiltTx; count: number } | null> {
  const { address } = await payerIdentity(ctx);
  const payments = (await listReceipts(fetcherOf(ctx), address)).slice(0, options.limit ?? 20);
  if (payments.length === 0) return null;
  const parts = payments.map((p) => spend.pubKey({ utxo: withInlineDatumOnly(p.utxo) }) as PartEntry);
  return { built: await build(ctx, "gather the payments", parts), count: payments.length };
}

export { SETTINGS_TOKEN_NAME, quantityOf };
