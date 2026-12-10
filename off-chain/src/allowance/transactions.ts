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
  walletBurnRedeemer,
  walletCloseRedeemer,
  walletConfigToData,
  walletDepositRedeemer,
  walletMintRedeemer,
  walletSpendRedeemer,
} from "@contracts-library/meshjs";

import {
  type AccountView,
  balanceOf,
  chargeStatus,
  findAccounts,
  listReceipts,
  loadAccount,
  planSubscriptions,
  sameTerms,
  type SubscriptionView,
} from "./accounts.js";
import { chainTime, paymentKeyHash, quantityOf, withInlineDatumOnly } from "./chain.js";
import {
  type AccountState,
  chargeAction,
  type Json,
  manageAction,
  openAction,
  receiptToData,
  topUpAction,
  walletDatumDataFor,
} from "./codec.js";
import { checkProfile, type MerchantProfile, publishProfileParts } from "./directory.js";
import { AllowanceError, wrapBuildError } from "./errors.js";
import { availableNow, chargeWindow, nextState } from "./period.js";
import {
  checkNewAllowance,
  deriveMerchant,
  MAX_ALLOWANCES,
  planAllowance,
  type Protocol,
  protocolOf,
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

/** Never spend UTxOs that carry a datum (receipts of payments): only plain funds pay. */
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

// -------------------------------------------------------------- protocol

/** A Plutus script as a transaction part takes it: attached, or by reference. */
type ScriptSource = Parameters<typeof spend.plutus>[0]["script"];

/** The protocol's scripts as transactions use them. */
export interface Scripts {
  protocol: Protocol;
  account: ScriptSource;
  rules: ScriptSource;
}

/** The outputs that store the protocol's scripts on chain, when they exist. */
export interface ReferenceScripts {
  account?: UTxO;
  rules?: UTxO;
}

const referenceCache = new Map<string, ReferenceScripts>();

/**
 * Find the protocol's reference scripts: the outputs at the reference address
 * that hold exactly the account script and the rule. They can never be spent,
 * so a complete answer is remembered.
 */
export async function findReferenceScripts(ctx: TxContext): Promise<ReferenceScripts> {
  const protocol = protocolOf(networkIdOf(ctx));
  const cached = referenceCache.get(protocol.referenceAddress);
  if (cached) return cached;
  const utxos = await fetcherOf(ctx).fetchAddressUTxOs(protocol.referenceAddress);
  const holding = (hash: string) => utxos.find((u) => u.output.scriptHash === hash && u.output.scriptRef);
  const found: ReferenceScripts = { account: holding(protocol.accountHash), rules: holding(protocol.rulesHash) };
  if (found.account && found.rules) referenceCache.set(protocol.referenceAddress, found);
  return found;
}

/** Forget the remembered reference scripts (a local devnet that was reset). */
export function forgetReferenceScripts(): void {
  referenceCache.clear();
}

/**
 * The scripts to build with: by reference when they are stored on chain (a
 * transaction then carries a pointer instead of the script), attached otherwise.
 */
export async function scriptsFor(ctx: TxContext): Promise<Scripts> {
  const protocol = protocolOf(networkIdOf(ctx));
  let refs: ReferenceScripts = {};
  try {
    refs = await findReferenceScripts(ctx);
  } catch {
    // could not look: attach the scripts
  }
  return attachedOr(protocol, refs);
}

/** The scripts, attached unless a reference output is given. */
export function attachedOr(protocol: Protocol, refs: ReferenceScripts = {}): Scripts {
  return {
    protocol,
    account: refs.account ? { reference: refs.account } : protocol.accountScript,
    rules: refs.rules ? { reference: refs.rules } : protocol.rulesScript,
  };
}

/**
 * Store one of the protocol's scripts on chain, at the reference address,
 * where nobody can spend it. Done once per network, by anyone.
 */
export async function publishReferenceScript(ctx: TxContext, which: "account" | "rules"): Promise<BuiltTx> {
  const protocol = protocolOf(networkIdOf(ctx));
  return build(ctx, "store the script on chain", [
    output({
      address: protocol.referenceAddress,
      value: {},
      scriptRef: which === "account" ? protocol.accountScript : protocol.rulesScript,
    }),
  ]);
}

/**
 * Register the rule's stake credential, which lets it run as a withdrawal.
 * Done once per network, by anyone; it can never be undone.
 */
export async function registerRules(ctx: TxContext): Promise<BuiltTx> {
  const protocol = protocolOf(networkIdOf(ctx));
  return build(ctx, "register the allowances rule", [registerWithdrawalScript(protocol.rulesScript)]);
}

// ------------------------------------------------------- account: create

/**
 * Lovelace an account UTxO must hold in `state`. Computed for the largest
 * state each row can reach and for any amount of each token, so a charge
 * (which makes the datum a few bytes bigger and must leave the lovelace as it
 * is) always fits. Rounded up to 0.1 ADA.
 */
export function accountMinLovelace(protocol: Protocol, state: AccountState, units: string[] = []): bigint {
  const widest = state.allowances.map((row) => ({
    ...row,
    period: 9_999_999_999_999,
    accSpend: row.maxSpend > row.accSpend ? row.maxSpend : row.accSpend,
  }));
  const value: Record<string, bigint> = { [protocol.nftUnit]: 1n };
  for (const unit of [...units, ...state.allowances.map((row) => unitOf(row.token))]) {
    if (unit !== "lovelace") value[unit] = 2n ** 62n;
  }
  const min = minCoin(
    output({
      address: protocol.accountAddress,
      value,
      datum: { type: "inline", data: walletDatumDataFor(protocol, { ...state, allowances: widest }) },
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

const stateOf = (view: AccountView, rows: Allowance[] = view.allowances): AccountState => ({
  owner: view.owner,
  seed: view.ref.seed,
  allowances: rows,
});

/** The key that signs for an account's owner. */
function ownerKey(owner: AccountView["owner"]): string {
  if (owner.kind !== "key") {
    throw new AllowanceError("WRONG_PAYER", "This account is owned by a script; build its transactions with that script");
  }
  return owner.hash;
}

/**
 * Open an account: spend one of the owner's UTxOs as the seed, mint the
 * account NFT and lock the deposit in it with its first allowances. Nothing
 * is registered and nothing else is paid: the scripts are shared.
 */
export async function openAccount(
  ctx: TxContext,
  options: {
    /** The token of the first deposit, and how much of it. */
    token?: TokenRef;
    deposit?: bigint;
    allowances?: NewAllowance[];
    now?: number;
    ttlMs?: number;
  } = {},
): Promise<{ built: BuiltTx; ref: AccountRef; rows: Allowance[] }> {
  const ttlMs = options.ttlMs ?? GRANT_TTL_MS;
  checkTtl(ttlMs);
  const deposit = options.deposit ?? 0n;
  if (deposit < 0n) throw new AllowanceError("INVALID_INPUT", "deposit cannot be negative");
  if (deposit > 0n && !options.token) throw new AllowanceError("INVALID_INPUT", "Say which token the deposit is in");
  const entries = options.allowances ?? [];
  entries.forEach(checkNewAllowance);
  if (entries.length > MAX_ALLOWANCES) throw new AllowanceError("INVALID_INPUT", `An account holds at most ${MAX_ALLOWANCES} allowances`);

  const { utxos, changeAddress } = await ctx.builder.readPayer(ctx.payer);
  const owner = paymentKeyHash(changeAddress);
  const seed = utxos.find(plainFunds);
  if (!seed) throw new AllowanceError("INSUFFICIENT_BALANCE", "The wallet has no UTxO to create an account from");
  if (deposit > 0n) {
    const unit = unitOf(options.token!);
    const have = utxos.filter(plainFunds).reduce((sum, u) => sum + (u.value[unit] ?? 0n), 0n);
    if (have < deposit) {
      throw new AllowanceError("INSUFFICIENT_BALANCE", `The wallet holds ${have} token units; the deposit needs ${deposit}`);
    }
  }

  // New rows start at the beginning of the current slot, from the chain's
  // clock (the rule checks it against the transaction's upper bound).
  const anchor = await slotNow(ctx, options.now);
  const rows = entries.map((row) => freshRow(row, anchor));
  const ref: AccountRef = { seed: { txHash: seed.txHash, outputIndex: seed.outputIndex } };
  const state: AccountState = { owner: { kind: "key", hash: owner }, seed: ref.seed, allowances: rows };
  const deposits: Record<string, bigint> = deposit > 0n ? { [unitOf(options.token!)]: deposit } : {};
  const parts = openAccountParts(await scriptsFor(ctx), state, deposits, seed, { until: anchor + ttlMs });
  return { built: await build(ctx, "open the account", parts), ref, rows };
}

/** The parts that open an account in `state`, as given: nothing is checked here. */
export function openAccountParts(
  scripts: Scripts,
  state: AccountState,
  deposits: Record<string, bigint>,
  seed: Parameters<typeof spend.pubKey>[0]["utxo"],
  options: { until: number; signer?: string; lovelace?: bigint },
): PartEntry[] {
  const { protocol } = scripts;
  const value: Record<string, bigint> = {
    lovelace: options.lovelace ?? accountMinLovelace(protocol, state, Object.keys(deposits)),
    [protocol.nftUnit]: 1n,
  };
  for (const [unit, quantity] of Object.entries(deposits)) if (quantity > 0n) value[unit] = quantity;
  return [
    guard.pubKey({ keyHash: options.signer ?? state.owner.hash }),
    mint.plutus({
      script: scripts.account,
      redeemer: { data: (tx) => walletMintRedeemer(tx.output("wallet")) },
      assets: { [WALLET_TOKEN_NAME]: 1n },
    }),
    // The rule checks the account's first state.
    withdrawal.plutus({ script: scripts.rules, redeemer: { data: openAction() }, amount: 0n }),
    spend.pubKey({ utxo: seed }) as PartEntry,
    output({
      label: "wallet",
      address: protocol.accountAddress,
      value,
      datum: { type: "inline", data: walletDatumDataFor(protocol, state) },
    }),
    validity({ until: options.until }),
  ];
}

// ------------------------------------------------- account: owner actions

/** The account UTxO's assets: its NFT, `lovelace` and `balances`. */
function accountValue(scripts: Scripts, lovelace: bigint, balances: Record<string, bigint>): Asset[] {
  const value: Asset[] = [
    { unit: "lovelace", quantity: lovelace.toString() },
    { unit: scripts.protocol.nftUnit, quantity: "1" },
  ];
  for (const [unit, quantity] of Object.entries(balances)) {
    if (quantity > 0n) value.push({ unit, quantity: quantity.toString() });
  }
  return value;
}

/**
 * The parts of an owner's `Manage` spend, as given: the account continues with
 * `rows`, `lovelace` and `balances` (defaults: what it has now).
 */
export function manageParts(p: {
  scripts: Scripts;
  view: AccountView;
  rows: Allowance[];
  lovelace?: bigint;
  balances?: Record<string, bigint>;
  /** Upper validity bound; needed when a row is added. */
  until?: number;
  /** Who signs as the owner (default: the account's owner). */
  signer?: string;
  /** Write this state instead of the honest one (for tests). */
  state?: AccountState;
}): PartEntry[] {
  const { view, scripts } = p;
  return [
    guard.pubKey({ keyHash: p.signer ?? view.owner.hash }),
    withdrawal.plutus({ script: scripts.rules, redeemer: { data: manageAction() }, amount: 0n }),
    p.until !== undefined && validity({ until: p.until }),
    spend.plutus({ utxo: view.utxo, script: scripts.account, redeemer: { data: walletSpendRedeemer() } }),
    output({
      label: "wallet",
      address: view.utxo.output.address,
      value: accountValue(scripts, p.lovelace ?? view.lovelace, p.balances ?? view.balances),
      datum: { type: "inline", data: walletDatumDataFor(scripts.protocol, p.state ?? stateOf(view, p.rows)) },
    }),
  ];
}

async function ownedAccount(ctx: TxContext, ref: AccountRef): Promise<AccountView> {
  const payer = await payerIdentity(ctx);
  const view = await loadAccount(fetcherOf(ctx), ref, networkIdOf(ctx));
  if (payer.keyHash !== ownerKey(view.owner)) throw new AllowanceError("WRONG_PAYER", "Only the account's owner can do this");
  return view;
}

/**
 * Add allowances to an account, and optionally funds, with one signature by
 * the owner. Each new row starts now unless it names a later `anchor`.
 */
export async function addAllowances(
  ctx: TxContext,
  ref: AccountRef,
  entries: NewAllowance[],
  options: { deposit?: { token: TokenRef; amount: bigint }; now?: number; ttlMs?: number } = {},
): Promise<{ built: BuiltTx; rows: Allowance[]; view: AccountView }> {
  const ttlMs = options.ttlMs ?? GRANT_TTL_MS;
  checkTtl(ttlMs);
  if (entries.length === 0) throw new AllowanceError("INVALID_INPUT", "Nothing to add");
  entries.forEach(checkNewAllowance);
  const view = await ownedAccount(ctx, ref);
  for (const entry of entries) {
    if (view.allowances.some((row) => sameTerms(row, entry))) {
      throw new AllowanceError("ALREADY_SUBSCRIBED", `The account already has the allowance "${entry.label}"`);
    }
  }
  if (view.allowances.length + entries.length > MAX_ALLOWANCES) {
    throw new AllowanceError("INVALID_INPUT", `An account holds at most ${MAX_ALLOWANCES} allowances`);
  }
  const balances = { ...view.balances };
  if (options.deposit && options.deposit.amount > 0n) {
    const unit = unitOf(options.deposit.token);
    balances[unit] = (balances[unit] ?? 0n) + options.deposit.amount;
  }
  const anchor = await slotNow(ctx, options.now);
  const rows = [...view.allowances, ...entries.map((row) => freshRow(row, anchor))];
  const scripts = await scriptsFor(ctx);
  // A bigger table needs a bigger UTxO: the owner brings the difference.
  const min = accountMinLovelace(scripts.protocol, stateOf(view, rows), Object.keys(balances));
  const parts = manageParts({
    scripts,
    view,
    rows,
    balances,
    lovelace: view.lovelace > min ? view.lovelace : min,
    until: anchor + ttlMs,
  });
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
  const scripts = await scriptsFor(ctx);
  const min = accountMinLovelace(scripts.protocol, stateOf(view, rows), Object.keys(view.balances));
  const parts = manageParts({ scripts, view, rows, lovelace: view.lovelace < min ? view.lovelace : min });
  return { built: await build(ctx, "remove the allowance", parts), rows, view };
}

/** Take `amount` of `token` out of the account, back to its owner. */
export async function withdraw(ctx: TxContext, ref: AccountRef, token: TokenRef, amount: bigint): Promise<BuiltTx> {
  if (!(amount > 0n)) throw new AllowanceError("INVALID_INPUT", "amount must be positive");
  const view = await ownedAccount(ctx, ref);
  const have = balanceOf(view, token);
  if (amount > have) throw new AllowanceError("INSUFFICIENT_BALANCE", `The account holds ${have} units`);
  const balances = { ...view.balances, [unitOf(token)]: have - amount };
  return build(ctx, "withdraw", manageParts({ scripts: await scriptsFor(ctx), view, rows: view.allowances, balances }));
}

/**
 * Add `amount` of `token` to an account. Anyone may pay: the owner adds any
 * token, anyone else only a token one of the account's allowances is in.
 */
export async function deposit(ctx: TxContext, ref: AccountRef, token: TokenRef, amount: bigint): Promise<BuiltTx> {
  if (!(amount > 0n)) throw new AllowanceError("INVALID_INPUT", "amount must be positive");
  const view = await loadAccount(fetcherOf(ctx), ref, networkIdOf(ctx));
  const scripts = await scriptsFor(ctx);
  const unit = unitOf(token);
  const payer = await payerIdentity(ctx);
  if (view.owner.kind === "key" && view.owner.hash === payer.keyHash) {
    const balances = { ...view.balances, [unit]: balanceOf(view, token) + amount };
    return build(ctx, "add funds", manageParts({ scripts, view, rows: view.allowances, balances }));
  }
  if (!view.allowances.some((row) => unitOf(row.token) === unit)) {
    throw new AllowanceError("INVALID_INPUT", "Only the owner can add a token none of the account's allowances is in");
  }
  return build(ctx, "add funds", topUpParts(scripts, view, { [unit]: amount }));
}

/** The parts of a deposit by anyone (`TopUp`), as given: the rule decides. */
export function topUpParts(
  scripts: Scripts,
  view: AccountView,
  added: Record<string, bigint>,
  options: { lovelace?: bigint; state?: AccountState } = {},
): PartEntry[] {
  const balances = { ...view.balances };
  for (const [unit, quantity] of Object.entries(added)) balances[unit] = (balances[unit] ?? 0n) + quantity;
  return [
    withdrawal.plutus({ script: scripts.rules, redeemer: { data: topUpAction() }, amount: 0n }),
    spend.plutus({
      utxo: view.utxo,
      script: scripts.account,
      redeemer: { data: (tx) => walletDepositRedeemer(tx.output("wallet")) },
    }),
    output({
      label: "wallet",
      address: view.utxo.output.address,
      value: accountValue(scripts, view.lovelace + (options.lovelace ?? 0n), balances),
      datum: { type: "inline", data: walletDatumDataFor(scripts.protocol, options.state ?? stateOf(view)) },
    }),
  ];
}

/**
 * Close the account: burn its NFT and send everything in it (tokens and ADA)
 * to the owner. Only the owner can sign it.
 */
export async function closeAccount(
  ctx: TxContext,
  ref: AccountRef,
): Promise<{ built: BuiltTx; balances: Record<string, bigint>; lovelace: bigint }> {
  const view = await ownedAccount(ctx, ref);
  const built = await build(ctx, "close the account", closeAccountParts(await scriptsFor(ctx), view));
  return { built, balances: view.balances, lovelace: view.lovelace };
}

/** The parts of a close, as given. */
export function closeAccountParts(scripts: Scripts, view: AccountView, options: { signer?: string } = {}): PartEntry[] {
  return [
    guard.pubKey({ keyHash: options.signer ?? view.owner.hash }),
    withdrawal.plutus({ script: scripts.rules, redeemer: { data: manageAction() }, amount: 0n }),
    spend.plutus({ utxo: view.utxo, script: scripts.account, redeemer: { data: walletCloseRedeemer() } }),
    mint.plutus({
      script: scripts.account,
      redeemer: { data: walletBurnRedeemer() },
      assets: { [WALLET_TOKEN_NAME]: -1n },
    }),
  ];
}

// ------------------------------------------------------------ subscribe

/** The payer's open accounts. */
export async function myAccounts(ctx: TxContext): Promise<AccountView[]> {
  const { keyHash } = await payerIdentity(ctx);
  return findAccounts(fetcherOf(ctx), keyHash, networkIdOf(ctx));
}

/**
 * Subscribe the payer to `plan`. With an account, this adds one row to it
 * (and `deposit` tokens, if given): one signature. Without one, it opens the
 * account with the deposit and the subscription in a single transaction.
 * The merchant finds the new subscriber on chain; nothing is sent to it.
 */
export async function subscribe(
  ctx: TxContext,
  plan: Plan,
  options: { deposit?: bigint; account?: AccountRef; now?: number; ttlMs?: number } = {},
): Promise<{ built: BuiltTx; ref: AccountRef; opened: boolean; row: Allowance }> {
  const entry = planAllowance(plan, networkIdOf(ctx));
  const account = options.account ?? (await myAccounts(ctx))[0]?.ref;
  if (!account) {
    const opened = await openAccount(ctx, {
      token: plan.token,
      deposit: options.deposit,
      allowances: [entry],
      now: options.now,
      ttlMs: options.ttlMs,
    });
    return { built: opened.built, ref: opened.ref, opened: true, row: opened.rows[0]! };
  }
  const added = await addAllowances(ctx, account, [entry], {
    deposit: options.deposit ? { token: plan.token, amount: options.deposit } : undefined,
    now: options.now,
    ttlMs: options.ttlMs,
  });
  return { built: added.built, ref: account, opened: false, row: added.rows[added.rows.length - 1]! };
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
  scripts: Scripts;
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
  /** Write this account state instead of the honest one (for tests). */
  accountState?: AccountState;
}): PartEntry[] {
  const { view, scripts } = p;
  const row = view.allowances[p.index]!;
  const unit = unitOf(row.token);
  const rows = p.rows ?? view.allowances.map((r, i) => (i === p.index ? { ...r, ...p.state } : r));
  const balances = { ...view.balances, [unit]: balanceOf(view, row.token) - p.amount };
  return [
    p.signers.map((keyHash) => guard.pubKey({ keyHash })),
    withdrawal.plutus({ script: scripts.rules, redeemer: { data: chargeAction(p.index) }, amount: 0n }),
    validity({ from: p.validFrom, until: p.validUntil }),
    spend.plutus({ utxo: view.utxo, script: scripts.account, redeemer: { data: walletSpendRedeemer() } }),
    p.settingsUtxo !== undefined && referenceInput({ utxo: p.settingsUtxo }),
    // The payment, tagged with its receipt: account, row and period.
    output({
      address: p.payTo ?? row.recipient,
      value: [{ unit, quantity: p.amount.toString() }],
      datum: {
        type: "inline",
        data: receiptToData({ account: view.ref.seed, label: row.label, period: p.state.period }),
      },
    }),
    // The account changes by exactly the amount charged.
    output({
      label: "wallet",
      address: view.utxo.output.address,
      value: accountValue(scripts, view.lovelace - (p.lovelaceTaken ?? 0n), balances),
      datum: { type: "inline", data: walletDatumDataFor(scripts.protocol, p.accountState ?? stateOf(view, rows)) },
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
  options: { now?: number; settingsUtxo?: UTxO; anchor?: number; view?: AccountView } = {},
): Promise<{ built: BuiltTx; amount: bigint; state: PeriodState; subscription: SubscriptionView }> {
  const fetcher = fetcherOf(ctx);
  const view = options.view ?? (await loadAccount(fetcher, ref, networkIdOf(ctx)));
  const now = options.now ?? (await chainTime(fetcher));
  const candidates = planSubscriptions(view, plan, networkIdOf(ctx)).filter(
    (s) => options.anchor === undefined || s.row.anchor === options.anchor,
  );
  if (candidates.length === 0) throw new AllowanceError("ALLOWANCE_NOT_FOUND", `The account is not subscribed to "${plan.id}"`);
  const balance = balanceOf(view, plan.token);
  const subscription = candidates.find((s) => chargeStatus(s.row, balance, now, slotLengthOf(ctx)).due) ?? candidates[0]!;
  const { row, index } = subscription;
  const witness = await spenderWitness(ctx, row, { settingsUtxo: options.settingsUtxo, merchant: plan.merchant });
  const status = chargeStatus(row, balance, now, slotLengthOf(ctx));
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
  const scripts = await scriptsFor(ctx);
  const parts = chargeParts({ scripts, view, index, amount: status.amount, state, ...witness, ...window });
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
  if (amount > balanceOf(view, row.token)) throw new AllowanceError("INSUFFICIENT_BALANCE", "The account holds less than that");
  const window = chargeWindow(row.anchor, row.interval, now, slotLengthOf(ctx));
  if (!window) throw new AllowanceError("WINDOW_TOO_SHORT", "The period ends too soon; charge in the next one");
  const state = nextState(row.anchor, row.interval, row, now, amount);
  const witness = await spenderWitness(ctx, row, options);
  const scripts = await scriptsFor(ctx);
  const parts = chargeParts({ scripts, view, index, amount, state, ...witness, ...window });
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
  const scripts = await scriptsFor(ctx);
  return build(ctx, "charge", chargeParts({ scripts, view, index, amount, state, ...witness, ...window }));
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
