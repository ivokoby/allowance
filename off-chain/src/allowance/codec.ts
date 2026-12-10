// Datum and redeemer encoding and decoding: the account's table of allowances,
// the receipt of a charge, and the account reference used in notices and
// pointers.

import {
  type Data,
  deserializeDatum,
  hexToString,
  mConStr0,
  mConStr1,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  stringToHex,
} from "@meshsdk/core";
import { addressToData, type WalletDatum, walletDatumToData } from "@contracts-library/meshjs";

import type { AccountScripts } from "./scripts.js";
import type { AccountRef, Allowance, Receipt, Spender } from "./types.js";

// Plutus data as `deserializeDatum` returns it.
export type Json = {
  constructor?: number | bigint;
  fields?: Json[];
  map?: Array<{ k: Json; v: Json }>;
  list?: Json[];
  int?: number | bigint;
  bytes?: string;
};

const isInt = (v: unknown): v is number | bigint => typeof v === "number" || typeof v === "bigint";
const constr = (j: Json | undefined): number | null => (isInt(j?.constructor) ? Number(j!.constructor) : null);

function int(j: Json | undefined, what: string): bigint {
  if (!isInt(j?.int)) throw new Error(`${what} is not an integer`);
  return BigInt(j!.int!);
}

function safeInt(j: Json | undefined, what: string): number {
  const n = Number(int(j, what));
  if (!Number.isSafeInteger(n)) throw new Error(`${what} is out of range`);
  return n;
}

function bytes(j: Json | undefined, what: string): string {
  if (typeof j?.bytes !== "string") throw new Error(`${what} is not bytes`);
  return j.bytes;
}

/** Bytes that are text: decoding and encoding them again gives the same bytes. */
function text(j: Json | undefined, what: string): string {
  const hex = bytes(j, what);
  const value = hexToString(hex);
  if (stringToHex(value) !== hex) throw new Error(`${what} is not text`);
  return value;
}

// ------------------------------------------------------------ allowances

export function spenderToData(spender: Spender): Data {
  return spender.kind === "key" ? mConStr0([spender.hash]) : mConStr1([spender.settingsPolicy]);
}

function decodeSpender(j: Json | undefined): Spender {
  const tag = constr(j);
  const hash = bytes(j?.fields?.[0], "spender");
  if (j?.fields?.length !== 1 || (tag !== 0 && tag !== 1)) throw new Error("not a spender");
  return tag === 0 ? { kind: "key", hash } : { kind: "members", settingsPolicy: hash };
}

/** `cardano/address.Address` as a bech32 address of the given network. */
function decodeAddress(j: Json | undefined, networkId: number): string {
  const [payment, stake] = j?.fields ?? [];
  if (constr(j) !== 0 || j?.fields?.length !== 2) throw new Error("not an address");
  const paymentTag = constr(payment);
  const paymentHash = bytes(payment?.fields?.[0], "payment credential");
  if (paymentTag !== 0 && paymentTag !== 1) throw new Error("not a payment credential");

  let stakeHash: string | undefined;
  let stakeIsScript = false;
  if (constr(stake) === 0) {
    // Some(Inline(credential)); pointer addresses are not supported.
    const referenced = stake!.fields?.[0];
    const credential = referenced?.fields?.[0];
    const credentialTag = constr(credential);
    if (constr(referenced) !== 0 || (credentialTag !== 0 && credentialTag !== 1)) {
      throw new Error("unsupported stake credential");
    }
    stakeHash = bytes(credential?.fields?.[0], "stake credential");
    stakeIsScript = credentialTag === 1;
  } else if (constr(stake) !== 1) {
    throw new Error("not an address");
  }
  const address =
    paymentTag === 0
      ? pubKeyAddress(paymentHash, stakeHash, stakeIsScript)
      : scriptAddress(paymentHash, stakeHash, stakeIsScript);
  return serializeAddressObj(address, networkId);
}

/** `Allowance` as Plutus data, fields in the validator's order. */
export function allowanceToData(row: Allowance): Data {
  return mConStr0([
    stringToHex(row.label),
    spenderToData(row.spender),
    addressToData(row.recipient),
    row.token.policyId,
    row.token.assetName,
    row.maxSpend,
    row.interval,
    row.anchor,
    row.period,
    row.accSpend,
  ]);
}

export function decodeAllowance(j: Json, networkId: number): Allowance {
  const f = j.fields ?? [];
  if (constr(j) !== 0 || f.length !== 10) throw new Error("not an allowance");
  return {
    label: text(f[0], "label"),
    spender: decodeSpender(f[1]),
    recipient: decodeAddress(f[2], networkId),
    token: { policyId: bytes(f[3], "policy id"), assetName: bytes(f[4], "asset name") },
    maxSpend: int(f[5], "max spend"),
    interval: safeInt(f[6], "interval"),
    anchor: safeInt(f[7], "anchor"),
    period: safeInt(f[8], "period"),
    accSpend: int(f[9], "spent"),
  };
}

/** The table (`List<Allowance>`) as Plutus data. */
export function tableToData(rows: Allowance[]): Data {
  return rows.map(allowanceToData);
}

export function decodeTable(j: Json, networkId: number): Allowance[] {
  if (!Array.isArray(j.list)) throw new Error("not a table of allowances");
  return j.list.map((row) => decodeAllowance(row, networkId));
}

/** The rule's redeemers: `Manage` and `Charge { index }`. */
export const manageAction = (): Data => mConStr0([]);
export const chargeAction = (index: number): Data => mConStr1([index]);

// ---------------------------------------------------------- wallet datum

/** The wallet datum of an account with the given table. */
export function walletDatumFor(scripts: AccountScripts, rows: Allowance[]): WalletDatum {
  return {
    spenders: [{ scriptHash: scripts.rulesHash, data: tableToData(rows) }],
    depositors: [{ scriptHash: scripts.depositHash, data: 0 }],
  };
}

export function walletDatumDataFor(scripts: AccountScripts, rows: Allowance[]): Data {
  return walletDatumToData(walletDatumFor(scripts, rows));
}

/** A wallet datum read back: the two maps, keys in order, and their data. */
export interface DecodedWalletDatum {
  spenders: Array<{ scriptHash: string; data: Json }>;
  depositors: Array<{ scriptHash: string; data: Json }>;
}

function decodeMap(j: Json | undefined): Array<{ scriptHash: string; data: Json }> {
  if (!Array.isArray(j?.map)) throw new Error("expected a map");
  return j!.map.map(({ k, v }) => {
    if (typeof k.bytes !== "string") throw new Error("expected a script hash key");
    return { scriptHash: k.bytes, data: v };
  });
}

/** Decode a smart wallet datum (inline datum CBOR). Throws when it is not one. */
export function decodeWalletDatum(cbor: string): DecodedWalletDatum {
  const json = deserializeDatum<Json>(cbor);
  if (constr(json) !== 0 || json.fields?.length !== 2) throw new Error("not a wallet datum");
  return { spenders: decodeMap(json.fields[0]), depositors: decodeMap(json.fields[1]) };
}

/** The stateless marker (`0`) the library's rules store. */
export const isZero = (j: Json): boolean => isInt(j.int) && BigInt(j.int) === 0n;

// ---------------------------------------------------------------- receipt

/** `Receipt { wallet, label, period }` as Plutus data. */
export function receiptToData(receipt: Receipt): Data {
  return mConStr0([receipt.account, stringToHex(receipt.label), receipt.period]);
}

/** Decode a receipt; null when the datum is not one. */
export function decodeReceipt(cbor: string): Receipt | null {
  try {
    const j = deserializeDatum<Json>(cbor);
    const f = j.fields ?? [];
    if (constr(j) !== 0 || f.length !== 3) return null;
    const account = bytes(f[0], "account");
    if (account.length !== 56) return null;
    return { account, label: text(f[1], "label"), period: safeInt(f[2], "period") };
  } catch {
    return null;
  }
}

// ------------------------------------------------------ account reference

/** Version of the account reference format. */
export const ACCOUNT_REF_VERSION = 2;

/**
 * An account reference as a datum:
 * `Constr 0 [version, seed_tx, seed_index, owner, token_policy, token_name]`.
 * It is what a notice (at a merchant's notice address) and a pointer (at the
 * owner's pointer address) carry. It is only a hint: readers always re-derive
 * the account from it and check what is on chain.
 */
export function accountRefToData(ref: AccountRef): Data {
  return mConStr0([
    ACCOUNT_REF_VERSION,
    ref.seed.txHash,
    ref.seed.outputIndex,
    ref.owner,
    ref.token.policyId,
    ref.token.assetName,
  ]);
}

/** Decode an account reference; null when the datum is not one we understand. */
export function decodeAccountRef(cbor: string): AccountRef | null {
  try {
    const j = deserializeDatum<Json>(cbor);
    const f = j.fields ?? [];
    if (constr(j) !== 0 || f.length !== 6) return null;
    if (safeInt(f[0], "version") !== ACCOUNT_REF_VERSION) return null;
    const ref: AccountRef = {
      seed: { txHash: bytes(f[1], "seed"), outputIndex: safeInt(f[2], "seed index") },
      owner: bytes(f[3], "owner"),
      token: { policyId: bytes(f[4], "token policy"), assetName: bytes(f[5], "token name") },
    };
    if (ref.seed.txHash.length !== 64 || ref.owner.length !== 56 || ref.token.policyId.length !== 56) return null;
    return ref;
  } catch {
    return null;
  }
}

/** The key that identifies an account everywhere: its seed, `txHash#index`. */
export const accountKey = (ref: Pick<AccountRef, "seed">): string => `${ref.seed.txHash}#${ref.seed.outputIndex}`;
