// Derive every script of a subscription from its plan and reference. The
// derivation is deterministic: the same inputs always give the same wallet
// address and script hashes, which is how anyone can check a subscription.

import {
  applyParamsToScript,
  mConStr1,
  type NativeScript,
  type PlutusScript,
  pubKeyAddress,
  resolveNativeScriptHash,
  resolveScriptHash,
  serializeAddressObj,
  stringToHex,
} from "@meshsdk/core";
import {
  assetDepositAllowListScript,
  fullRecipientAllowListScript,
  SETTINGS_TOKEN_NAME,
  type SettingsParams,
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
} from "@contracts-library/meshjs";

import { type Blueprint, tokenPeriodLimitCode } from "./blueprint.js";
import { AllowanceError } from "./errors.js";
import type { MerchantRef, OutRef, Plan, SubscriptionRef, TokenRef } from "./types.js";

/** Asset name of every subscription wallet's NFT: "allowance". */
export const WALLET_TOKEN_NAME = stringToHex("allowance");

/** Lovelace each subscription wallet keeps (refunded on cancel). See spec: the datum grows on the first charge. */
export const WALLET_LOVELACE = 3_000_000n;

/** Delay (ms) between proposing and applying a change to a merchant's Settings. */
export const SETTINGS_APPLY_DELAY = 0;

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
  /** Policy of the Settings NFT; a parameter of every subscriber wallet. */
  settingsPolicy: string;
  settingsAddress: string;
  /** Unit of the Settings NFT (policy + "settings"). */
  settingsUnit: string;
  /** Where subscriptions leave their notices: the merchant key's enterprise address. */
  noticeAddress: string;
}

export function deriveMerchant(
  merchant: Pick<MerchantRef, "keyHash" | "settingsSeed">,
  networkId: number,
): MerchantScripts {
  const script = settingsScript(merchantSettingsParams(merchant));
  const policy = resolveScriptHash(script.code, script.version);
  return {
    settingsScript: script,
    settingsPolicy: policy,
    settingsAddress: settingsScriptAddress(script, networkId),
    settingsUnit: policy + SETTINGS_TOKEN_NAME,
    noticeAddress: noticeAddressOf(merchant.keyHash, networkId),
  };
}

/** The enterprise address (no stake part) of a payment key. */
export function noticeAddressOf(keyHash: string, networkId: number): string {
  return serializeAddressObj(pubKeyAddress(keyHash), networkId);
}

// ---------------------------------------------------------- subscription

export interface SubscriptionScripts extends MerchantScripts {
  walletScript: PlutusScript;
  walletHash: string;
  walletAddress: string;
  /** Unit of the wallet NFT. */
  nftUnit: string;
  /** Our rule: at most `price` per period. */
  limitScript: PlutusScript;
  limitHash: string;
  /** contracts-library: payouts only to the merchant's address. */
  allowScript: PlutusScript;
  allowHash: string;
  /** contracts-library: only the plan's token (and ADA) may be deposited. */
  depositScript: PlutusScript;
  depositHash: string;
  /** Unit of the plan's token. */
  tokenUnit: string;
}

const HEX56 = /^[0-9a-f]{56}$/;
const HEX64 = /^[0-9a-f]{64}$/;

function checkOutRef(ref: OutRef, what: string) {
  if (!HEX64.test(ref.txHash) || !Number.isInteger(ref.outputIndex) || ref.outputIndex < 0) {
    throw new AllowanceError("INVALID_INPUT", `${what} is not a valid UTxO reference`);
  }
}

/** Reject plans and references the scripts would refuse anyway, with a clear message. */
export function checkPlan(plan: Plan): void {
  if (!HEX56.test(plan.merchant.keyHash)) throw new AllowanceError("INVALID_INPUT", "merchant key hash is not valid");
  checkOutRef(plan.merchant.settingsSeed, "merchant settings seed");
  if (!HEX56.test(plan.token.policyId)) throw new AllowanceError("INVALID_INPUT", "token policy id is not valid");
  if (!(plan.price > 0n)) throw new AllowanceError("INVALID_INPUT", "price must be positive");
  if (!(Number.isSafeInteger(plan.interval) && plan.interval > 0)) {
    throw new AllowanceError("INVALID_INPUT", "interval must be a positive number of ms");
  }
  if (new TextEncoder().encode(plan.id).length > 32 || plan.id.length === 0) {
    throw new AllowanceError("INVALID_INPUT", "plan id must be 1 to 32 bytes");
  }
}

export function checkRef(ref: SubscriptionRef): void {
  checkOutRef(ref.seed, "subscription seed");
  if (!HEX56.test(ref.admin)) throw new AllowanceError("INVALID_INPUT", "subscriber key hash is not valid");
  if (!(Number.isSafeInteger(ref.anchor) && ref.anchor >= 0)) {
    throw new AllowanceError("INVALID_INPUT", "subscription start is not valid");
  }
}

/** Every script, hash and address of one subscription. */
export function deriveSubscription(
  plan: Plan,
  ref: SubscriptionRef,
  networkId: number,
  blueprint?: Blueprint,
): SubscriptionScripts {
  checkPlan(plan);
  checkRef(ref);
  const merchant = deriveMerchant(plan.merchant, networkId);

  const walletScript = smartWalletScript({
    seedUtxo: ref.seed,
    settingsPolicy: merchant.settingsPolicy,
    settingsTokenName: SETTINGS_TOKEN_NAME,
    walletTokenName: WALLET_TOKEN_NAME,
    admin: { kind: "key", hash: ref.admin },
  });
  const walletHash = resolveScriptHash(walletScript.code, walletScript.version);
  const wallet = { kind: "script", hash: walletHash } as const;

  // token_period_limit(wallet, wallet_token_name, policy_id, asset_name,
  //                    interval, max_spend, anchor)
  const limitScript: PlutusScript = {
    code: applyParamsToScript(
      tokenPeriodLimitCode(blueprint),
      [
        mConStr1([walletHash]),
        WALLET_TOKEN_NAME,
        plan.token.policyId,
        plan.token.assetName,
        plan.interval,
        plan.price,
        ref.anchor,
      ],
      "Mesh",
    ),
    version: "V3",
  };
  const allowScript = fullRecipientAllowListScript({
    wallet,
    walletTokenName: WALLET_TOKEN_NAME,
    allowed: [plan.merchant.address],
  });
  const depositScript = assetDepositAllowListScript({
    wallet,
    walletTokenName: WALLET_TOKEN_NAME,
    allowed: [[plan.token.policyId, [plan.token.assetName]]],
  });

  return {
    ...merchant,
    walletScript,
    walletHash,
    walletAddress: smartWalletScriptAddress(walletScript, networkId),
    nftUnit: walletHash + WALLET_TOKEN_NAME,
    limitScript,
    limitHash: resolveScriptHash(limitScript.code, "V3"),
    allowScript,
    allowHash: resolveScriptHash(allowScript.code, allowScript.version),
    depositScript,
    depositHash: resolveScriptHash(depositScript.code, depositScript.version),
    tokenUnit: unitOf(plan.token),
  };
}
