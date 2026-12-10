// The merchant directory: how a merchant publishes its plans on chain, so
// that anyone (the web app, a wallet, another frontend) can list merchants
// and subscribe without a configuration file.
//
// A merchant's profile is a UTxO at the DIRECTORY ADDRESS, the address of a
// native script nobody can satisfy, so no one can move or delete a
// profile. It holds one PROFILE TOKEN minted under the native policy
// `sig(merchant key)`: only that key can mint it, so a profile carrying it was
// published by that merchant. A merchant updates its plans by publishing a
// newer profile; readers take the newest one per merchant.
//
// The profile names the merchant's admin key (it signs the profile and governs
// the merchant's Settings), the address payments go to, which may be any
// address, and the Settings instance that lists the keys allowed to charge.

import {
  type Data,
  deserializeAddress,
  deserializeDatum,
  guard,
  hexToString,
  mConStr0,
  mint,
  type NativeScript,
  output,
  type PartEntry,
  resolveNativeScriptHash,
  serializeData,
  serializeNativeScript,
  stringToHex,
  type IFetcher,
  type UTxO,
} from "@meshsdk/core";

import { quantityOf } from "./chain.js";
import { AllowanceError } from "./errors.js";
import { deriveMerchant } from "./scripts.js";
import type { MerchantRef, Plan, TokenRef } from "./types.js";

/**
 * The native script behind the directory address. It can never be satisfied:
 * it needs a transaction that expired before slot 0, signed by a "key" that is
 * only a hash of a label (blake2b-224 of "allowance/merchant-directory/v1"), so
 * nobody holds it. The label makes the address Allowance's own.
 */
export const DIRECTORY_SCRIPT: NativeScript = {
  type: "all",
  scripts: [
    { type: "sig", keyHash: "fc09d4909c268e98c7c02e85344173113247d9e0b83d9e3856c9af85" },
    { type: "before", slot: "0" },
  ],
};

/** Asset name of a profile token: "allowance-profile". */
export const PROFILE_TOKEN_NAME = stringToHex("allowance-profile");

/** Version of the profile datum format. */
export const PROFILE_VERSION = 1;

/**
 * Lovelace locked with a profile (it never comes back: the directory cannot be
 * spent): the ledger minimum for its size, rounded up to 0.1 ADA.
 */
export function profileLovelace(profile: MerchantProfile): bigint {
  const datumBytes = BigInt(serializeData(profileToData(profile)).length / 2);
  const min = (160n + 250n + datumBytes) * 4_310n;
  return ((min + 99_999n) / 100_000n) * 100_000n;
}

export interface ProfilePlan {
  /** Unique per merchant, ASCII, at most 32 bytes. */
  id: string;
  title: string;
  description: string;
  /** Token units per period. */
  price: bigint;
  /** Period length in ms. */
  interval: number;
  /** How many periods a checkout suggests pre-funding. */
  suggestedPeriods: number;
}

/** What a merchant publishes. */
export interface MerchantProfile {
  name: string;
  merchant: MerchantRef;
  token: TokenRef;
  plans: ProfilePlan[];
  /** When it was published (POSIX ms); the newest profile of a merchant wins. */
  publishedAt: number;
}

export function directoryAddress(networkId: number): string {
  return serializeNativeScript(DIRECTORY_SCRIPT, undefined, networkId).address;
}

/** The policy only `keyHash` can mint under. */
export function profilePolicyScript(keyHash: string): NativeScript {
  return { type: "sig", keyHash };
}

export function profileUnit(keyHash: string): string {
  return resolveNativeScriptHash(profilePolicyScript(keyHash)) + PROFILE_TOKEN_NAME;
}

/** The SDK plans of a profile. */
export function profilePlans(profile: MerchantProfile): Plan[] {
  return profile.plans.map((p) => ({
    id: p.id,
    merchant: profile.merchant,
    token: profile.token,
    price: p.price,
    interval: p.interval,
  }));
}

const MAX_TEXT = 120;
const PLAN_ID = /^[a-z0-9-]{1,32}$/;

/** Check a profile before publishing it; throws INVALID_INPUT with the reason. */
export function checkProfile(profile: MerchantProfile): void {
  const fail = (why: string) => {
    throw new AllowanceError("INVALID_INPUT", why);
  };
  const name = profile.name.trim();
  if (!name || new TextEncoder().encode(name).length > 64) fail("The merchant name must have 1 to 64 bytes");
  if (profile.plans.length < 1 || profile.plans.length > 8) fail("A merchant publishes 1 to 8 plans");
  const ids = new Set<string>();
  for (const p of profile.plans) {
    if (!PLAN_ID.test(p.id)) fail(`Plan id "${p.id}" must be 1 to 32 lowercase letters, digits or dashes`);
    if (ids.has(p.id)) fail(`Plan id "${p.id}" is repeated`);
    ids.add(p.id);
    if (!p.title.trim() || p.title.length > MAX_TEXT) fail("Each plan needs a title of up to 120 characters");
    if (p.description.length > MAX_TEXT) fail("A plan description has at most 120 characters");
    if (!(p.price > 0n)) fail("A plan's price must be positive");
    if (!Number.isSafeInteger(p.interval) || p.interval < 60_000) fail("A plan's period must be at least one minute");
    if (!Number.isInteger(p.suggestedPeriods) || p.suggestedPeriods < 1 || p.suggestedPeriods > 24) {
      fail("Suggested periods must be between 1 and 24");
    }
  }
}

/**
 * `Constr 0 [version, name, admin_key_hash, payout_address, settings_seed_tx, settings_seed_index,
 *  token_policy, token_name, [Constr 0 [id, title, description, price, interval, periods]], published_at]`
 */
export function profileToData(profile: MerchantProfile): Data {
  const { merchant, token } = profile;
  return mConStr0([
    PROFILE_VERSION,
    stringToHex(profile.name.trim()),
    merchant.keyHash,
    stringToHex(merchant.address),
    merchant.settingsSeed.txHash,
    merchant.settingsSeed.outputIndex,
    token.policyId,
    token.assetName,
    profile.plans.map((p) =>
      mConStr0([stringToHex(p.id), stringToHex(p.title), stringToHex(p.description), p.price, p.interval, p.suggestedPeriods]),
    ),
    profile.publishedAt,
  ]);
}

type Json = { constructor?: number | bigint; fields?: Json[]; list?: Json[]; int?: number | bigint; bytes?: string };
const int = (j: Json | undefined, what: string): bigint => {
  if (typeof j?.int !== "number" && typeof j?.int !== "bigint") throw new Error(`${what} is not an integer`);
  return BigInt(j.int);
};
const bytes = (j: Json | undefined, what: string): string => {
  if (typeof j?.bytes !== "string") throw new Error(`${what} is not bytes`);
  return j.bytes;
};
const safe = (v: bigint, what: string): number => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`${what} is out of range`);
  return n;
};

/** Decode a profile datum; null when it is not a profile we understand. */
export function decodeProfile(cbor: string): MerchantProfile | null {
  try {
    const j = deserializeDatum<Json>(cbor);
    const f = j.fields ?? [];
    if (Number(j.constructor) !== 0 || f.length !== 10 || int(f[0], "version") !== BigInt(PROFILE_VERSION)) return null;
    const plans = (f[8]?.list ?? []).map((p): ProfilePlan => {
      const g = p.fields ?? [];
      if (Number(p.constructor) !== 0 || g.length !== 6) throw new Error("not a plan");
      return {
        id: hexToString(bytes(g[0], "id")),
        title: hexToString(bytes(g[1], "title")),
        description: hexToString(bytes(g[2], "description")),
        price: int(g[3], "price"),
        interval: safe(int(g[4], "interval"), "interval"),
        suggestedPeriods: safe(int(g[5], "periods"), "periods"),
      };
    });
    const profile: MerchantProfile = {
      name: hexToString(bytes(f[1], "name")),
      merchant: {
        keyHash: bytes(f[2], "key hash"),
        address: hexToString(bytes(f[3], "address")),
        settingsSeed: { txHash: bytes(f[4], "seed"), outputIndex: safe(int(f[5], "seed index"), "seed index") },
      },
      token: { policyId: bytes(f[6], "token policy"), assetName: bytes(f[7], "token name") },
      plans,
      publishedAt: safe(int(f[9], "published at"), "published at"),
    };
    checkProfile(profile);
    return profile;
  } catch {
    return null;
  }
}

/** The parts that publish `profile` (signed by the merchant's key). */
export function publishProfileParts(profile: MerchantProfile, networkId: number): PartEntry[] {
  const { keyHash } = profile.merchant;
  return [
    guard.pubKey({ keyHash }),
    mint.native({ script: profilePolicyScript(keyHash), assets: { [PROFILE_TOKEN_NAME]: 1n } }),
    output({
      address: directoryAddress(networkId),
      value: { lovelace: profileLovelace(profile), [profileUnit(keyHash)]: 1n },
      datum: { type: "inline", data: profileToData(profile) },
    }),
  ];
}

/** A profile found in the directory, with the UTxO it was read from. */
export interface DirectoryEntry {
  profile: MerchantProfile;
  utxo: UTxO;
}

/**
 * Every merchant in the directory: for each merchant key, its newest profile
 * that carries that key's profile token.
 * With `checkSettings`, also only merchants whose Settings UTxO exists.
 */
export async function readDirectory(
  fetcher: IFetcher,
  networkId: number,
  options: { checkSettings?: boolean } = {},
): Promise<DirectoryEntry[]> {
  const utxos = await fetcher.fetchAddressUTxOs(directoryAddress(networkId));
  const newest = new Map<string, DirectoryEntry>();
  for (const utxo of utxos) {
    const cbor = utxo.output.plutusData;
    const profile = cbor ? decodeProfile(cbor) : null;
    if (!profile) continue;
    const { keyHash, address } = profile.merchant;
    if (quantityOf(utxo, profileUnit(keyHash)) < 1n) continue; // not minted by that key
    try {
      deserializeAddress(address); // the payout address must at least be an address
    } catch {
      continue;
    }
    const seen = newest.get(keyHash);
    if (!seen || seen.profile.publishedAt < profile.publishedAt) newest.set(keyHash, { profile, utxo });
  }
  let entries = [...newest.values()];
  if (options.checkSettings) {
    const checked = await Promise.all(
      entries.map(async (e) => {
        const { settingsAddress, settingsUnit } = deriveMerchant(e.profile.merchant, networkId);
        try {
          return (await fetcher.fetchAddressUTxOs(settingsAddress, settingsUnit)).length > 0 ? e : null;
        } catch {
          return null;
        }
      }),
    );
    entries = checked.filter((e): e is DirectoryEntry => e !== null);
  }
  return entries.sort((a, b) => a.profile.name.localeCompare(b.profile.name));
}

/** A plan id from a title: lowercase ASCII words joined by dashes. */
export function planIdFrom(title: string, taken: string[] = []): string {
  const base =
    title
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 28) || "plan";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}
