// Reading subscriptions back from the chain: find them through their notices
// and verify each one by re-deriving its scripts. A notice, a wallet datum or
// anything else read from the chain is never trusted on its own.

import type { IFetcher, UTxO } from "@meshsdk/core";

import { quantityOf, withInlineDatumOnly } from "./chain.js";
import { decodeNotice, decodePeriodState, decodeWalletDatum, isZero } from "./codec.js";
import { AllowanceError } from "./errors.js";
import { availableNow, chargeWindow, nextPeriodStart, periodEnd } from "./period.js";
import { deriveSubscription, noticeAddressOf, type SubscriptionScripts } from "./scripts.js";
import type { MerchantRef, PeriodState, Plan, SubscriptionRef } from "./types.js";

/** A subscription as it is on chain right now, checked against its plan. */
export interface SubscriptionView {
  plan: Plan;
  ref: SubscriptionRef;
  scripts: SubscriptionScripts;
  walletUtxo: UTxO;
  /** Token units in the wallet. */
  balance: bigint;
  /** Lovelace in the wallet UTxO (refunded on cancel, with the rule deposits). */
  lovelace: bigint;
  state: PeriodState;
}

export type Verification =
  | { ok: true; view: SubscriptionView }
  | { ok: false; code: "WALLET_NOT_FOUND" | "RULES_MODIFIED"; reason: string; scripts: SubscriptionScripts };

/**
 * Check that the wallet a reference points to exists and carries exactly the
 * plan's rules: same scripts, same order, the library rules' stateless marker,
 * and a readable state for ours. A wallet whose subscriber changed its rules
 * (`UpdatePermissions`), or one created with other parameters, fails here.
 */
export async function verifySubscription(
  fetcher: IFetcher,
  plan: Plan,
  ref: SubscriptionRef,
  networkId: number,
): Promise<Verification> {
  const scripts = deriveSubscription(plan, ref, networkId);
  const utxos = await fetcher.fetchAddressUTxOs(scripts.walletAddress, scripts.nftUnit);
  const found = utxos.find((u) => quantityOf(u, scripts.nftUnit) === 1n);
  if (!found) {
    return { ok: false, code: "WALLET_NOT_FOUND", reason: "No wallet at the derived address (closed or never created)", scripts };
  }
  const fail = (reason: string): Verification => ({ ok: false, code: "RULES_MODIFIED", reason, scripts });
  const walletUtxo = withInlineDatumOnly(found);

  const cbor = walletUtxo.output.plutusData;
  if (!cbor) return fail("The wallet UTxO has no inline datum");
  let state: PeriodState;
  try {
    const datum = decodeWalletDatum(cbor);
    const spenders = datum.spenders.map((s) => s.scriptHash);
    const depositors = datum.depositors.map((s) => s.scriptHash);
    if (spenders.length !== 2 || spenders[0] !== scripts.limitHash || spenders[1] !== scripts.allowHash) {
      return fail("The wallet's spending rules are not the plan's");
    }
    if (depositors.length !== 1 || depositors[0] !== scripts.depositHash) {
      return fail("The wallet's deposit rule is not the plan's");
    }
    if (!isZero(datum.spenders[1]!.data) || !isZero(datum.depositors[0]!.data)) {
      return fail("A library rule holds unexpected data");
    }
    state = decodePeriodState(datum.spenders[0]!.data);
  } catch (error) {
    return fail(`The wallet datum cannot be read: ${(error as Error).message}`);
  }

  return {
    ok: true,
    view: {
      plan,
      ref,
      scripts,
      walletUtxo,
      balance: quantityOf(walletUtxo, scripts.tokenUnit),
      lovelace: quantityOf(walletUtxo, "lovelace"),
      state,
    },
  };
}

/** Like `verifySubscription`, but throws an AllowanceError when it fails. */
export async function loadSubscription(
  fetcher: IFetcher,
  plan: Plan,
  ref: SubscriptionRef,
  networkId: number,
): Promise<SubscriptionView> {
  const result = await verifySubscription(fetcher, plan, ref, networkId);
  if (!result.ok) throw new AllowanceError(result.code, result.reason);
  return result.view;
}

/**
 * Wait until a just-created subscription can be read and verified. Public
 * indexers can lag a few seconds behind a confirmed transaction, and an
 * asset-filtered address query sometimes more than a plain one.
 */
export async function awaitSubscription(
  fetcher: IFetcher,
  plan: Plan,
  ref: SubscriptionRef,
  networkId: number,
  options: { timeoutMs?: number; pollMs?: number } = {},
): Promise<SubscriptionView> {
  const { timeoutMs = 120_000, pollMs = 4_000 } = options;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let result: Verification | undefined;
    try {
      result = await verifySubscription(fetcher, plan, ref, networkId);
    } catch {
      // a failed request: try again
    }
    if (result?.ok) return result.view;
    if (result && result.code === "RULES_MODIFIED") throw new AllowanceError(result.code, result.reason);
    if (Date.now() > deadline) {
      throw new AllowanceError("WALLET_NOT_FOUND", "The subscription's wallet did not appear in time");
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** A notice found at a merchant's notice address. */
export interface Notice {
  ref: SubscriptionRef;
  utxo: UTxO;
}

/**
 * Every well-formed notice at a merchant's notice address, optionally only for
 * some plans or one subscriber. Not verified: pass each to
 * `verifySubscription`. Duplicates (same seed) are dropped.
 */
export async function listNotices(
  fetcher: IFetcher,
  merchant: Pick<MerchantRef, "keyHash">,
  networkId: number,
  filter: { planIds?: string[]; admin?: string } = {},
): Promise<Notice[]> {
  const utxos = await fetcher.fetchAddressUTxOs(noticeAddressOf(merchant.keyHash, networkId));
  const seen = new Set<string>();
  const notices: Notice[] = [];
  for (const utxo of utxos) {
    const ref = utxo.output.plutusData ? decodeNotice(utxo.output.plutusData) : null;
    if (!ref) continue;
    if (filter.planIds && !filter.planIds.includes(ref.planId)) continue;
    if (filter.admin && ref.admin !== filter.admin) continue;
    const key = `${ref.seed.txHash}#${ref.seed.outputIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    notices.push({ ref, utxo });
  }
  return notices;
}

/** Can the merchant charge this subscription at `now`, and how much? */
export type ChargeStatus =
  | { due: true; amount: bigint; periodEnd: number }
  | {
      due: false;
      reason: "NOT_STARTED" | "ALREADY_CHARGED" | "INSUFFICIENT_BALANCE" | "WINDOW_TOO_SHORT";
      /** When the next charge can happen (start of the next period, or of the subscription). */
      nextAt: number;
    };

/**
 * Charges are all or nothing: the full price once per period, only when the
 * wallet holds at least that much.
 */
export function chargeStatus(view: SubscriptionView, now: number, slotLengthMs = 1000): ChargeStatus {
  const { anchor } = view.ref;
  const { interval, price } = view.plan;
  if (now < anchor) return { due: false, reason: "NOT_STARTED", nextAt: anchor };
  const end = periodEnd(anchor, interval, now);
  const available = availableNow(anchor, interval, price, view.state, now);
  if (available < price) return { due: false, reason: "ALREADY_CHARGED", nextAt: nextPeriodStart(anchor, interval, now) };
  if (view.balance < price) return { due: false, reason: "INSUFFICIENT_BALANCE", nextAt: end };
  if (!chargeWindow(anchor, interval, now, slotLengthMs)) {
    return { due: false, reason: "WINDOW_TOO_SHORT", nextAt: end };
  }
  return { due: true, amount: price, periodEnd: end };
}
