// Derive every script of a merchant and of an account from their references.
// The derivation is deterministic: the same inputs always give the same
// addresses and script hashes, which is how anyone can check an account.

import {
  deserializeAddress,
  applyParamsToScript,
  mConStr0,
  mConStr1,
  type NativeScript,
  type PlutusScript,
  pubKeyAddress,
  resolveNativeScriptHash,
  resolveScriptHash,
  serializeAddressObj,
  serializeNativeScript,
  serializePlutusScript,
  stringToHex,
} from "@meshsdk/core";
import {
  assetDepositAllowListScript,
  SETTINGS_TOKEN_NAME,
  type SettingsParams,
  settingsScript,
  settingsScriptAddress,
} from "@contracts-library/meshjs";

import { accountCode, allowancesCode, type Blueprint } from "./blueprint.js";
import { AllowanceError } from "./errors.js";
import type { AccountRef, MerchantRef, NewAllowance, OutRef, Plan, TokenRef } from "./types.js";

/** Asset name of every account's NFT: "allowance". */
export const WALLET_TOKEN_NAME = stringToHex("allowance");

/** Delay (ms) between proposing and applying a change to a merchant's Settings. */
export const SETTINGS_APPLY_DELAY = 0;

/** Most rows an account's table may hold (`max_allowances` on chain). */
export const MAX_ALLOWANCES = 16;

/** Longest label of a row, in bytes (`max_label_length` on chain). */
export const MAX_LABEL_BYTES = 32;

/** `policyId + assetName`, the unit MeshJS uses for a token. */
export const unitOf = (token: TokenRef): string => token.policyId + token.assetName;

// ------------------------------------------------------------------ tUSD

/**
 * The test stablecoin's minting policy: a native script that is always
 * satisfied, so anyone can mint it (testnet only; on mainnet a plan names a
 * real stablecoin and nothing else changes, the token is a parameter).
 */
export const TEST_TOKEN_SCRIPT: NativeScript = { type: "all", scripts: [] };

export const TEST_TOKEN_NAME = stringToHex("tUSD");

/** tUSD uses 6 decimals, like USDM: 1 tUSD = 1_000_000 units. */
export const TEST_TOKEN_DECIMALS = 6;

export function testToken(): TokenRef {
  return { policyId: resolveNativeScriptHash(TEST_TOKEN_SCRIPT), assetName: TEST_TOKEN_NAME };
}

// ------------------------------------------------------------ validation

const HEX56 = /^[0-9a-f]{56}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX = /^([0-9a-f]{2})*$/;

function checkOutRef(ref: OutRef, what: string) {
  if (!HEX64.test(ref.txHash) || !Number.isInteger(ref.outputIndex) || ref.outputIndex < 0) {
    throw new AllowanceError("INVALID_INPUT", `${what} is not a valid UTxO reference`);
  }
}

function checkToken(token: TokenRef) {
  if (!HEX56.test(token.policyId)) throw new AllowanceError("INVALID_INPUT", "token policy id is not valid");
  if (!HEX.test(token.assetName) || token.assetName.length > 64) {
    throw new AllowanceError("INVALID_INPUT", "token asset name is not valid");
  }
}

/** Reject plans the scripts would refuse anyway, with a clear message. */
/** Shortest usable period: a charge needs room for its validity range inside one. */
export const MIN_INTERVAL_MS = 60_000;

function checkInterval(interval: number): void {
  if (!(Number.isSafeInteger(interval) && interval >= MIN_INTERVAL_MS)) {
    throw new AllowanceError("INVALID_INPUT", "the period must be at least one minute, in ms");
  }
}

export function checkPlan(plan: Plan): void {
  if (!HEX56.test(plan.merchant.keyHash)) throw new AllowanceError("INVALID_INPUT", "merchant key hash is not valid");
  checkOutRef(plan.merchant.settingsSeed, "merchant settings seed");
  checkToken(plan.token);
  if (!(plan.price > 0n)) throw new AllowanceError("INVALID_INPUT", "price must be positive");
  checkInterval(plan.interval);
  const bytes = new TextEncoder().encode(plan.id).length;
  if (bytes === 0 || bytes > MAX_LABEL_BYTES) {
    throw new AllowanceError("INVALID_INPUT", `plan id must be 1 to ${MAX_LABEL_BYTES} bytes`);
  }
}

export function checkAccountRef(ref: AccountRef): void {
  checkOutRef(ref.seed, "account seed");
  if (!HEX56.test(ref.owner)) throw new AllowanceError("INVALID_INPUT", "owner key hash is not valid");
  checkToken(ref.token);
}

/** Reject a row the rule would refuse, with a clear message. */
export function checkNewAllowance(row: NewAllowance): void {
  const bytes = new TextEncoder().encode(row.label).length;
  if (bytes === 0 || bytes > MAX_LABEL_BYTES) {
    throw new AllowanceError("INVALID_INPUT", `a label must be 1 to ${MAX_LABEL_BYTES} bytes`);
  }
  const who = row.spender.kind === "key" ? row.spender.hash : row.spender.settingsPolicy;
  if (!HEX56.test(who)) throw new AllowanceError("INVALID_INPUT", "the spender is not a valid key or policy hash");
  checkToken(row.token);
  if (!(row.maxSpend > 0n)) throw new AllowanceError("INVALID_INPUT", "the budget per period must be positive");
  checkInterval(row.interval);
  try {
    deserializeAddress(row.recipient);
  } catch {
    throw new AllowanceError("INVALID_INPUT", "the recipient is not a valid address");
  }
  if (row.anchor !== undefined && !(Number.isSafeInteger(row.anchor) && row.anchor >= 0)) {
    throw new AllowanceError("INVALID_INPUT", "the start is not valid");
  }
}

// -------------------------------------------------------------- merchant

/** The contracts-library parameters of a merchant's Settings instance. */
export function merchantSettingsParams(merchant: Pick<MerchantRef, "keyHash" | "settingsSeed">): SettingsParams {
  const auth = { kind: "key", hash: merchant.keyHash } as const;
  return {
    seedUtxo: merchant.settingsSeed,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: SETTINGS_APPLY_DELAY,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

export interface MerchantScripts {
  settingsScript: PlutusScript;
  /** Policy of the Settings NFT: what a subscription row names as its spender. */
  settingsPolicy: string;
  settingsAddress: string;
  /** Unit of the Settings NFT (policy + "settings"). */
  settingsUnit: string;
  /** Where accounts leave their notices: the admin key's enterprise address. */
  noticeAddress: string;
}

const merchantCache = new Map<string, MerchantScripts>();

export function deriveMerchant(
  merchant: Pick<MerchantRef, "keyHash" | "settingsSeed">,
  networkId: number,
): MerchantScripts {
  const key = `${merchant.keyHash}|${merchant.settingsSeed.txHash}#${merchant.settingsSeed.outputIndex}|${networkId}`;
  const cached = merchantCache.get(key);
  if (cached) return cached;
  const script = settingsScript(merchantSettingsParams(merchant));
  const policy = resolveScriptHash(script.code, script.version);
  const derived: MerchantScripts = {
    settingsScript: script,
    settingsPolicy: policy,
    settingsAddress: settingsScriptAddress(script, networkId),
    settingsUnit: policy + SETTINGS_TOKEN_NAME,
    noticeAddress: noticeAddressOf(merchant.keyHash, networkId),
  };
  merchantCache.set(key, derived);
  return derived;
}

/** The enterprise address (no stake part) of a payment key. */
export function noticeAddressOf(keyHash: string, networkId: number): string {
  return serializeAddressObj(pubKeyAddress(keyHash), networkId);
}

/** The row a subscription to `plan` adds to an account's table. */
export function planAllowance(plan: Plan, networkId: number): NewAllowance {
  checkPlan(plan);
  return {
    label: plan.id,
    spender: { kind: "members", settingsPolicy: deriveMerchant(plan.merchant, networkId).settingsPolicy },
    recipient: plan.merchant.address,
    token: plan.token,
    maxSpend: plan.price,
    interval: plan.interval,
  };
}

// --------------------------------------------------------------- account

export interface AccountScripts {
  /** The account validator (spend and mint), a fork of the reference smart wallet. */
  accountScript: PlutusScript;
  accountHash: string;
  accountAddress: string;
  /** Unit of the account's NFT. */
  nftUnit: string;
  /** Our rule: the table of allowances. */
  rulesScript: PlutusScript;
  rulesHash: string;
  /** contracts-library: only the account's token (and ADA) may be deposited. */
  depositScript: PlutusScript;
  depositHash: string;
  /** Unit of the account's token. */
  tokenUnit: string;
  /** Where the owner's account pointers live: a native script only the owner can spend. */
  pointerScript: NativeScript;
  pointerAddress: string;
}

/** The native script behind an owner's pointer address. */
export function pointerScriptOf(owner: string): NativeScript {
  return { type: "sig", keyHash: owner };
}

/** Where `owner`'s account pointers live. */
export function pointerAddressOf(owner: string, networkId: number): string {
  return serializeNativeScript(pointerScriptOf(owner), undefined, networkId).address;
}

const accountCache = new Map<string, AccountScripts>();

/** Every script, hash and address of one account. */
export function deriveAccount(ref: AccountRef, networkId: number, blueprint?: Blueprint): AccountScripts {
  checkAccountRef(ref);
  const key = `${ref.seed.txHash}#${ref.seed.outputIndex}|${ref.owner}|${unitOf(ref.token)}|${networkId}`;
  if (!blueprint) {
    const cached = accountCache.get(key);
    if (cached) return cached;
  }
  const owner = mConStr0([ref.owner]); // Credential.VerificationKey

  // account(seed_utxo, wallet_token_name, admin)
  const accountScript: PlutusScript = {
    code: applyParamsToScript(
      accountCode(blueprint),
      [mConStr0([ref.seed.txHash, ref.seed.outputIndex]), WALLET_TOKEN_NAME, owner],
      "Mesh",
    ),
    version: "V3",
  };
  const accountHash = resolveScriptHash(accountScript.code, "V3");

  // allowances(wallet, wallet_token_name, owner)
  const rulesScript: PlutusScript = {
    code: applyParamsToScript(allowancesCode(blueprint), [mConStr1([accountHash]), WALLET_TOKEN_NAME, owner], "Mesh"),
    version: "V3",
  };
  const depositScript = assetDepositAllowListScript({
    wallet: { kind: "script", hash: accountHash },
    walletTokenName: WALLET_TOKEN_NAME,
    allowed: [[ref.token.policyId, [ref.token.assetName]]],
  });

  const derived: AccountScripts = {
    accountScript,
    accountHash,
    accountAddress: serializePlutusScript(accountScript, undefined, networkId).address,
    nftUnit: accountHash + WALLET_TOKEN_NAME,
    rulesScript,
    rulesHash: resolveScriptHash(rulesScript.code, "V3"),
    depositScript,
    depositHash: resolveScriptHash(depositScript.code, depositScript.version),
    tokenUnit: unitOf(ref.token),
    pointerScript: pointerScriptOf(ref.owner),
    pointerAddress: pointerAddressOf(ref.owner, networkId),
  };
  if (!blueprint) accountCache.set(key, derived);
  return derived;
}
