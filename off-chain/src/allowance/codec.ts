// Datum encoding and decoding: the wallet datum (with our rule's state) and the
// subscription notice.

import { type Data, deserializeDatum, hexToString, mConStr0, stringToHex } from "@meshsdk/core";
import { type WalletDatum, walletDatumToData } from "@contracts-library/meshjs";

import type { SubscriptionScripts } from "./scripts.js";
import type { PeriodState, SubscriptionRef } from "./types.js";

/** `TokenPeriodState { period, acc_spend }` as Plutus data. */
export function periodStateToData(state: PeriodState): Data {
  return mConStr0([state.period, state.accSpend]);
}

/** The wallet datum of a subscription with the given rule state. */
export function walletDatumFor(scripts: SubscriptionScripts, state: PeriodState): WalletDatum {
  return {
    spenders: [
      { scriptHash: scripts.limitHash, data: periodStateToData(state) },
      { scriptHash: scripts.allowHash, data: 0 },
    ],
    depositors: [{ scriptHash: scripts.depositHash, data: 0 }],
  };
}

export function walletDatumDataFor(scripts: SubscriptionScripts, state: PeriodState): Data {
  return walletDatumToData(walletDatumFor(scripts, state));
}

// Plutus data as `deserializeDatum` returns it.
type Json = {
  constructor?: number | bigint;
  fields?: Json[];
  map?: Array<{ k: Json; v: Json }>;
  list?: Json[];
  int?: number | bigint;
  bytes?: string;
};

const isInt = (v: unknown): v is number | bigint => typeof v === "number" || typeof v === "bigint";
const constr = (j: Json | undefined): number | null =>
  isInt(j?.constructor) ? Number(j!.constructor) : null;

function toSafeNumber(v: number | bigint, what: string): number {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`${what} is out of range`);
  return n;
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

/** Decode `TokenPeriodState`. */
export function decodePeriodState(j: Json): PeriodState {
  const [period, acc] = j.fields ?? [];
  if (constr(j) !== 0 || !isInt(period?.int) || !isInt(acc?.int)) throw new Error("not a period state");
  return { period: toSafeNumber(period.int, "period"), accSpend: BigInt(acc.int) };
}

/** The stateless marker (`0`) the library's rules store. */
export const isZero = (j: Json): boolean => isInt(j.int) && BigInt(j.int) === 0n;

// ----------------------------------------------------------------- notice

/** Version of the notice format. */
export const NOTICE_VERSION = 1;

/**
 * The notice a subscription leaves at the merchant's notice address, so the
 * merchant (and the subscriber, from any device) can find it:
 * `Constr 0 [version, plan_id, seed_tx, seed_index, admin, anchor]`.
 * It is only a hint: readers always re-derive and check the wallet.
 */
export function noticeToData(ref: SubscriptionRef): Data {
  return mConStr0([
    NOTICE_VERSION,
    stringToHex(ref.planId),
    ref.seed.txHash,
    ref.seed.outputIndex,
    ref.admin,
    ref.anchor,
  ]);
}

/** Decode a notice; null when the datum is not a notice we understand. */
export function decodeNotice(cbor: string): SubscriptionRef | null {
  try {
    const j = deserializeDatum<Json>(cbor);
    const [version, planId, seedTx, seedIndex, admin, anchor] = j.fields ?? [];
    if (constr(j) !== 0 || j.fields?.length !== 6) return null;
    if (!isInt(version?.int) || Number(version.int) !== NOTICE_VERSION) return null;
    if (typeof planId?.bytes !== "string" || typeof seedTx?.bytes !== "string") return null;
    if (!isInt(seedIndex?.int) || typeof admin?.bytes !== "string" || !isInt(anchor?.int)) return null;
    return {
      planId: hexToString(planId.bytes),
      seed: { txHash: seedTx.bytes, outputIndex: toSafeNumber(seedIndex.int, "seed index") },
      admin: admin.bytes,
      anchor: toSafeNumber(anchor.int, "anchor"),
    };
  } catch {
    return null;
  }
}
