import { deserializeDatum, serializeData, type UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import {
  decodeNotice,
  decodePeriodState,
  decodeWalletDatum,
  noticeToData,
  periodStateToData,
  walletDatumDataFor,
} from "./codec.js";
import { AllowanceError, wrapBuildError } from "./errors.js";
import { availableNow, chargeWindow, nextState, periodEnd, spentThisPeriod } from "./period.js";
import { deriveSubscription, noticeAddressOf, testToken, unitOf } from "./scripts.js";
import { chargeStatus, listNotices, verifySubscription } from "./subscriptions.js";
import type { Plan, SubscriptionRef } from "./types.js";

// ------------------------------------------------------------------ periods
// Same cases as on-chain/lib/allowance/token_period_limit_logic.test.ak:
// interval 1_000, anchor 10_500, price 100.

const ANCHOR = 10_500;
const INTERVAL = 1_000;

describe("period arithmetic (mirrors the validator)", () => {
  it("anchors periods at the subscription start, not at a fixed grid", () => {
    expect(periodEnd(ANCHOR, INTERVAL, 10_500)).toBe(11_500);
    expect(periodEnd(ANCHOR, INTERVAL, 11_499)).toBe(11_500);
    expect(periodEnd(ANCHOR, INTERVAL, 11_500)).toBe(12_500);
    // 11_000 is a multiple of the interval: a grid would reset here, we don't.
    expect(periodEnd(ANCHOR, INTERVAL, 11_000)).toBe(11_500);
  });

  it("refuses times before the start", () => {
    expect(() => periodEnd(ANCHOR, INTERVAL, 10_499)).toThrow();
    expect(() => periodEnd(ANCHOR, 0, 10_600)).toThrow();
  });

  it("adds charges inside one period and resets in the next", () => {
    const charged = { period: 11_500, accSpend: 60n };
    expect(spentThisPeriod(ANCHOR, INTERVAL, charged, 11_000)).toBe(60n);
    expect(availableNow(ANCHOR, INTERVAL, 100n, charged, 11_000)).toBe(40n);
    expect(availableNow(ANCHOR, INTERVAL, 100n, charged, 11_600)).toBe(100n);
    expect(nextState(ANCHOR, INTERVAL, charged, 11_000, 40n)).toEqual({ period: 11_500, accSpend: 100n });
    expect(nextState(ANCHOR, INTERVAL, charged, 12_000, 100n)).toEqual({ period: 12_500, accSpend: 100n });
  });

  it("gives one price after missed periods, never a catch-up", () => {
    const old = { period: 11_500, accSpend: 100n };
    expect(availableNow(ANCHOR, INTERVAL, 100n, old, 15_000)).toBe(100n);
  });

  it("keeps a charge's validity range inside the current period", () => {
    const window = chargeWindow(0, 300_000, 100_000)!;
    expect(window.validFrom).toBe(100_000);
    expect(window.validUntil).toBe(220_000); // capped by the TTL
    const late = chargeWindow(0, 300_000, 250_000)!;
    expect(late.validUntil).toBe(299_000); // one slot before the period end
    expect(chargeWindow(0, 300_000, 290_000)).toBeNull(); // too little left
  });
});

// -------------------------------------------------------------------- codec

describe("datum codec", () => {
  it("round-trips the rule state through CBOR", () => {
    const state = { period: 1_700_000_300_000, accSpend: 10_000_000n };
    const cbor = serializeData(periodStateToData(state));
    expect(decodePeriodState(deserializeDatum(cbor))).toEqual(state);
  });

  it("round-trips a notice and rejects anything else", () => {
    const ref: SubscriptionRef = {
      planId: "pro",
      seed: { txHash: "ab".repeat(32), outputIndex: 3 },
      admin: "cd".repeat(28),
      anchor: 1_700_000_000_000,
    };
    expect(decodeNotice(serializeData(noticeToData(ref)))).toEqual(ref);
    expect(decodeNotice(serializeData(periodStateToData({ period: 1, accSpend: 2n })))).toBeNull();
    expect(decodeNotice("00")).toBeNull();
  });
});

// ------------------------------------------- derivation and verification

const MERCHANT_KEY = "11".repeat(28);
const plan: Plan = {
  id: "pro",
  merchant: {
    keyHash: MERCHANT_KEY,
    address: noticeAddressOf(MERCHANT_KEY, 0),
    settingsSeed: { txHash: "22".repeat(32), outputIndex: 0 },
  },
  token: testToken(),
  price: 10_000_000n,
  interval: 300_000,
};
const ref: SubscriptionRef = {
  planId: "pro",
  seed: { txHash: "33".repeat(32), outputIndex: 1 },
  admin: "44".repeat(28),
  anchor: 1_700_000_000_000,
};

/** A fetcher that serves the given UTxOs at their addresses (enough for the SDK's reads). */
function fakeFetcher(utxos: UTxO[]) {
  return {
    fetchAddressUTxOs: async (address: string, asset?: string) =>
      utxos.filter(
        (u) => u.output.address === address && (!asset || u.output.amount.some((a) => a.unit === asset)),
      ),
  } as unknown as Parameters<typeof verifySubscription>[0];
}

function walletUtxo(datumCbor: string, tusd = 30_000_000n): UTxO {
  const scripts = deriveSubscription(plan, ref, 0);
  return {
    input: { txHash: "55".repeat(32), outputIndex: 0 },
    output: {
      address: scripts.walletAddress,
      amount: [
        { unit: "lovelace", quantity: "3000000" },
        { unit: scripts.nftUnit, quantity: "1" },
        { unit: unitOf(plan.token), quantity: tusd.toString() },
      ],
      plutusData: datumCbor,
    },
  };
}

describe.skipIf(!hasBundledBlueprint())("subscription derivation and verification", () => {
  it("derives the same scripts from the same plan and reference", () => {
    const a = deriveSubscription(plan, ref, 0);
    const b = deriveSubscription(plan, { ...ref }, 0);
    expect(a.walletAddress).toBe(b.walletAddress);
    expect([a.limitHash, a.allowHash, a.depositHash]).toEqual([b.limitHash, b.allowHash, b.depositHash]);
    expect(a.walletAddress.startsWith("addr_test1")).toBe(true);
  });

  it("gives a different rule for a different price, start or merchant address", () => {
    const base = deriveSubscription(plan, ref, 0);
    expect(deriveSubscription({ ...plan, price: 1n }, ref, 0).limitHash).not.toBe(base.limitHash);
    expect(deriveSubscription(plan, { ...ref, anchor: ref.anchor + 1 }, 0).limitHash).not.toBe(base.limitHash);
    const otherPayee = { ...plan, merchant: { ...plan.merchant, address: noticeAddressOf("99".repeat(28), 0) } };
    expect(deriveSubscription(otherPayee, ref, 0).allowHash).not.toBe(base.allowHash);
  });

  it("rejects unusable plans before building anything", () => {
    expect(() => deriveSubscription({ ...plan, price: 0n }, ref, 0)).toThrow(AllowanceError);
    expect(() => deriveSubscription({ ...plan, interval: 0 }, ref, 0)).toThrow(AllowanceError);
    expect(() => deriveSubscription(plan, { ...ref, admin: "zz" }, 0)).toThrow(AllowanceError);
  });

  it("accepts a wallet with exactly the plan's rules", async () => {
    const scripts = deriveSubscription(plan, ref, 0);
    const datum = serializeData(walletDatumDataFor(scripts, { period: 0, accSpend: 0n }));
    const result = await verifySubscription(fakeFetcher([walletUtxo(datum)]), plan, ref, 0);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.view.balance).toBe(30_000_000n);
      expect(result.view.state).toEqual({ period: 0, accSpend: 0n });
      expect(decodeWalletDatum(datum).spenders.map((s) => s.scriptHash)).toEqual([scripts.limitHash, scripts.allowHash]);
    }
  });

  it("rejects a wallet whose rules differ from the plan (A14, A16)", async () => {
    // Same wallet address, but the subscriber registered a cheaper rule.
    const cheaper = deriveSubscription({ ...plan, price: 1n }, ref, 0);
    const datum = serializeData(walletDatumDataFor(cheaper, { period: 0, accSpend: 0n }));
    const result = await verifySubscription(fakeFetcher([walletUtxo(datum)]), plan, ref, 0);
    expect(result).toMatchObject({ ok: false, code: "RULES_MODIFIED" });
  });

  it("reports a closed or missing wallet", async () => {
    const result = await verifySubscription(fakeFetcher([]), plan, ref, 0);
    expect(result).toMatchObject({ ok: false, code: "WALLET_NOT_FOUND" });
  });

  it("lists well-formed notices once and skips junk (A15)", async () => {
    const at = noticeAddressOf(MERCHANT_KEY, 0);
    const notice = (data: string, i: number): UTxO => ({
      input: { txHash: "66".repeat(32), outputIndex: i },
      output: { address: at, amount: [{ unit: "lovelace", quantity: "1200000" }], plutusData: data },
    });
    const good = serializeData(noticeToData(ref));
    const fetcher = fakeFetcher([notice(good, 0), notice(good, 1), notice("d87980", 2)]);
    const found = await listNotices(fetcher, plan.merchant, 0);
    expect(found.map((n) => n.ref)).toEqual([ref]);
    expect(await listNotices(fetcher, plan.merchant, 0, { admin: "77".repeat(28) })).toEqual([]);
  });

  it("charges the full price once per period, only with enough balance", async () => {
    const scripts = deriveSubscription(plan, ref, 0);
    const view = async (state: { period: number; accSpend: bigint }, tusd = 30_000_000n) => {
      const datum = serializeData(walletDatumDataFor(scripts, state));
      const result = await verifySubscription(fakeFetcher([walletUtxo(datum, tusd)]), plan, ref, 0);
      if (!result.ok) throw new Error(result.reason);
      return result.view;
    };
    const t = ref.anchor + 1_000;
    expect(chargeStatus(await view({ period: 0, accSpend: 0n }), ref.anchor - 1)).toMatchObject({ due: false, reason: "NOT_STARTED" });
    expect(chargeStatus(await view({ period: 0, accSpend: 0n }), t)).toEqual({
      due: true,
      amount: plan.price,
      periodEnd: ref.anchor + plan.interval,
    });
    const charged = { period: ref.anchor + plan.interval, accSpend: plan.price };
    expect(chargeStatus(await view(charged), t)).toMatchObject({ due: false, reason: "ALREADY_CHARGED", nextAt: ref.anchor + plan.interval });
    expect(chargeStatus(await view(charged), ref.anchor + plan.interval + 1_000)).toMatchObject({ due: true });
    expect(chargeStatus(await view({ period: 0, accSpend: 0n }, 5n), t)).toMatchObject({ due: false, reason: "INSUFFICIENT_BALANCE" });
  });
});

describe("errors", () => {
  it("explains a script rejection", () => {
    const error = wrapBuildError("charge", Object.assign(new Error("boom"), { code: "EVALUATION_FAILED" }));
    expect(error.code).toBe("TX_REJECTED");
    expect(error.message).toContain("on-chain rules rejected");
  });
});
