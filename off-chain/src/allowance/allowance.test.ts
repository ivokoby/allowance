import { deserializeDatum, serializeData, type UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  chargeStatus,
  findAccounts,
  listNotices,
  listReceipts,
  matchesPlan,
  merchantSubscriptions,
  planSubscriptions,
  verifyAccount,
} from "./accounts.js";
import { hasBundledBlueprint } from "./blueprint.js";
import {
  accountRefToData,
  decodeAccountRef,
  decodeReceipt,
  decodeTable,
  decodeWalletDatum,
  receiptToData,
  tableToData,
  walletDatumDataFor,
} from "./codec.js";
import { AllowanceError, wrapBuildError } from "./errors.js";
import { availableNow, chargeWindow, nextState, periodEnd, spentThisPeriod } from "./period.js";
import {
  checkNewAllowance,
  checkPlan,
  deriveAccount,
  deriveMerchant,
  noticeAddressOf,
  planAllowance,
  pointerAddressOf,
  testToken,
  unitOf,
} from "./scripts.js";
import type { AccountRef, Allowance, Plan } from "./types.js";

// ------------------------------------------------------------------ periods
// Same cases as on-chain/lib/allowance/table.test.ak: interval 1_000,
// anchor 10_500, budget 100.

const ANCHOR = 10_500;
const INTERVAL = 1_000;

describe("period arithmetic (mirrors the validator)", () => {
  it("anchors periods at the allowance's start, not at a fixed grid", () => {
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

  it("gives one budget after missed periods, never a catch-up", () => {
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

// -------------------------------------------------------------------- fixtures

const MERCHANT_KEY = "11".repeat(28);
const OWNER = "44".repeat(28);
const AGENT = "66".repeat(28);
const plan: Plan = {
  id: "pro",
  merchant: {
    keyHash: MERCHANT_KEY,
    // Payments may go to any address: here, one the merchant key does not control.
    address: noticeAddressOf("77".repeat(28), 0),
    settingsSeed: { txHash: "22".repeat(32), outputIndex: 0 },
  },
  token: testToken(),
  price: 10_000_000n,
  interval: 300_000,
};
const ref: AccountRef = { seed: { txHash: "33".repeat(32), outputIndex: 1 }, owner: OWNER, token: testToken() };
const START = 1_700_000_000_000;

const subscription: Allowance = { ...planAllowance(plan, 0), anchor: START, period: 0, accSpend: 0n };
const agentRow: Allowance = {
  label: "research-agent",
  spender: { kind: "key", hash: AGENT },
  recipient: noticeAddressOf("88".repeat(28), 0),
  token: testToken(),
  maxSpend: 50_000_000n,
  interval: 604_800_000,
  anchor: START + 5_000,
  period: START + 5_000 + 604_800_000,
  accSpend: 12_000_000n,
};

// ---------------------------------------------------------------------- codec

describe("datum codec", () => {
  it("round-trips a table through CBOR, row for row", () => {
    const rows = [subscription, agentRow];
    const decoded = decodeTable(deserializeDatum(serializeData(tableToData(rows))), 0);
    expect(decoded).toEqual(rows);
  });

  it("round-trips an account reference and rejects anything else", () => {
    expect(decodeAccountRef(serializeData(accountRefToData(ref)))).toEqual(ref);
    expect(decodeAccountRef(serializeData(receiptToData({ account: "ab".repeat(28), label: "pro", period: 1 })))).toBeNull();
    expect(decodeAccountRef("00")).toBeNull();
  });

  it("round-trips a receipt", () => {
    const receipt = { account: "ab".repeat(28), label: "pro", period: START + 300_000 };
    expect(decodeReceipt(serializeData(receiptToData(receipt)))).toEqual(receipt);
    expect(decodeReceipt(serializeData(accountRefToData(ref)))).toBeNull();
  });
});

// ------------------------------------------------- derivation and verification

/** A fetcher that serves the given UTxOs at their addresses (enough for the SDK's reads). */
function fakeFetcher(utxos: UTxO[]) {
  return {
    fetchAddressUTxOs: async (address: string, asset?: string) =>
      utxos.filter((u) => u.output.address === address && (!asset || u.output.amount.some((a) => a.unit === asset))),
  } as unknown as Parameters<typeof verifyAccount>[0];
}

function at(address: string, datumCbor: string, amount: UTxO["output"]["amount"] = [{ unit: "lovelace", quantity: "1500000" }], ix = 0): UTxO {
  return { input: { txHash: "55".repeat(32), outputIndex: ix }, output: { address, amount, plutusData: datumCbor } };
}

function accountUtxo(rows: Allowance[], tusd = 30_000_000n, of: AccountRef = ref): UTxO {
  const scripts = deriveAccount(of, 0);
  return at(scripts.accountAddress, serializeData(walletDatumDataFor(scripts, rows)), [
    { unit: "lovelace", quantity: "3000000" },
    { unit: scripts.nftUnit, quantity: "1" },
    { unit: unitOf(of.token), quantity: tusd.toString() },
  ]);
}

describe.skipIf(!hasBundledBlueprint())("account derivation and verification", () => {
  it("derives the same scripts from the same reference", () => {
    const a = deriveAccount(ref, 0);
    const b = deriveAccount({ ...ref }, 0);
    expect(a.accountAddress).toBe(b.accountAddress);
    expect(a.rulesHash).toBe(b.rulesHash);
  });

  it("gives a different account for a different seed, owner or token", () => {
    const base = deriveAccount(ref, 0);
    expect(deriveAccount({ ...ref, seed: { ...ref.seed, outputIndex: 2 } }, 0).accountHash).not.toBe(base.accountHash);
    expect(deriveAccount({ ...ref, owner: AGENT }, 0).accountHash).not.toBe(base.accountHash);
    expect(deriveAccount({ ...ref, owner: AGENT }, 0).rulesHash).not.toBe(base.rulesHash);
    expect(deriveAccount({ ...ref, token: { ...ref.token, assetName: "00" } }, 0).depositHash).not.toBe(base.depositHash);
  });

  it("turns a plan into a row charged by the merchant's keys and paid to its payout address", () => {
    const row = planAllowance(plan, 0);
    expect(row).toEqual({
      label: "pro",
      spender: { kind: "members", settingsPolicy: deriveMerchant(plan.merchant, 0).settingsPolicy },
      recipient: plan.merchant.address,
      token: plan.token,
      maxSpend: plan.price,
      interval: plan.interval,
    });
    expect(matchesPlan(subscription, plan, 0)).toBe(true);
    expect(matchesPlan({ ...subscription, maxSpend: plan.price + 1n }, plan, 0)).toBe(false);
    expect(matchesPlan({ ...subscription, recipient: agentRow.recipient }, plan, 0)).toBe(false);
    expect(matchesPlan(agentRow, plan, 0)).toBe(false);
  });

  it("rejects unusable plans and rows before building anything", () => {
    expect(() => checkPlan({ ...plan, price: 0n })).toThrow(AllowanceError);
    expect(() => checkPlan({ ...plan, interval: 1_000 })).toThrow(AllowanceError);
    expect(() => checkPlan({ ...plan, id: "x".repeat(33) })).toThrow(AllowanceError);
    expect(() => checkNewAllowance({ ...agentRow, maxSpend: 0n })).toThrow(AllowanceError);
    expect(() => checkNewAllowance({ ...agentRow, recipient: "nowhere" })).toThrow(AllowanceError);
    expect(() => checkNewAllowance({ ...agentRow, spender: { kind: "key", hash: "abc" } })).toThrow(AllowanceError);
    expect(() => checkNewAllowance(agentRow)).not.toThrow();
  });

  it("accepts an account with exactly the expected rules", async () => {
    const result = await verifyAccount(fakeFetcher([accountUtxo([subscription, agentRow])]), ref, 0);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.view.balance).toBe(30_000_000n);
      expect(result.view.allowances).toEqual([subscription, agentRow]);
      expect(planSubscriptions(result.view, plan, 0).map((s) => s.index)).toEqual([0]);
    }
  });

  it("rejects an account whose rules are not the derived ones", async () => {
    const scripts = deriveAccount(ref, 0);
    const other = deriveAccount({ ...ref, owner: AGENT }, 0);
    // The right address and NFT, but another owner's rule as the spender.
    const forged = at(scripts.accountAddress, serializeData(walletDatumDataFor({ ...scripts, rulesHash: other.rulesHash }, [subscription])), [
      { unit: "lovelace", quantity: "3000000" },
      { unit: scripts.nftUnit, quantity: "1" },
    ]);
    expect(await verifyAccount(fakeFetcher([forged]), ref, 0)).toMatchObject({ ok: false, code: "RULES_MODIFIED" });
    // No depositor rule: anyone could bloat the account.
    const open = at(scripts.accountAddress, serializeData(walletDatumDataFor({ ...scripts, depositHash: other.depositHash }, [subscription])), [
      { unit: "lovelace", quantity: "3000000" },
      { unit: scripts.nftUnit, quantity: "1" },
    ]);
    expect(await verifyAccount(fakeFetcher([open]), ref, 0)).toMatchObject({ ok: false, code: "RULES_MODIFIED" });
    expect(() => decodeWalletDatum("00")).toThrow();
  });

  it("reports a closed or missing account", async () => {
    expect(await verifyAccount(fakeFetcher([]), ref, 0)).toMatchObject({ ok: false, code: "WALLET_NOT_FOUND" });
  });

  it("finds an owner's accounts through pointers, once each, skipping junk", async () => {
    const pointers = pointerAddressOf(OWNER, 0);
    const pointer = serializeData(accountRefToData(ref));
    const someoneElses = serializeData(accountRefToData({ ...ref, owner: AGENT }));
    const found = await findAccounts(
      fakeFetcher([accountUtxo([subscription]), at(pointers, pointer, undefined, 1), at(pointers, pointer, undefined, 2), at(pointers, "00", undefined, 3), at(pointers, someoneElses, undefined, 4)]),
      OWNER,
      0,
    );
    expect(found.map((a) => a.ref)).toEqual([ref]);
  });

  it("lists a merchant's subscriptions from notices, verifying each account", async () => {
    const notices = noticeAddressOf(MERCHANT_KEY, 0);
    const closedRef = { ...ref, seed: { ...ref.seed, outputIndex: 9 } };
    const fetcher = fakeFetcher([
      accountUtxo([agentRow, subscription]),
      at(notices, serializeData(accountRefToData(ref)), undefined, 1),
      at(notices, serializeData(accountRefToData(ref)), undefined, 2), // a duplicate notice
      at(notices, serializeData(accountRefToData(closedRef)), undefined, 3),
      at(notices, "00", undefined, 4), // junk
    ]);
    expect(await listNotices(fetcher, { keyHash: MERCHANT_KEY }, 0)).toEqual([ref, closedRef]);
    const found = await merchantSubscriptions(fetcher, [plan], 0);
    expect(found.subscriptions.map((s) => [s.index, s.plan.id])).toEqual([[1, "pro"]]);
    expect(found.closed).toEqual([closedRef]);
  });

  it("charges the full price once per period, only with enough balance", () => {
    expect(chargeStatus(subscription, 30_000_000n, START + 1_000)).toMatchObject({ due: true, amount: plan.price });
    expect(chargeStatus(subscription, 30_000_000n, START - 1)).toMatchObject({ due: false, reason: "NOT_STARTED" });
    expect(chargeStatus(subscription, 9_999_999n, START + 1_000)).toMatchObject({ due: false, reason: "INSUFFICIENT_BALANCE" });
    const charged = { ...subscription, period: START + 300_000, accSpend: plan.price };
    expect(chargeStatus(charged, 30_000_000n, START + 1_000)).toMatchObject({ due: false, reason: "ALREADY_CHARGED", nextAt: START + 300_000 });
    expect(chargeStatus(charged, 30_000_000n, START + 300_000)).toMatchObject({ due: true });
    expect(chargeStatus(subscription, 30_000_000n, START + 295_000)).toMatchObject({ due: false, reason: "WINDOW_TOO_SHORT" });
  });

  it("reads the receipts of the payments at an address", async () => {
    const receipt = { account: deriveAccount(ref, 0).accountHash, label: "pro", period: START + 300_000 };
    const address = plan.merchant.address;
    const found = await listReceipts(
      fakeFetcher([at(address, serializeData(receiptToData(receipt)), undefined, 1), at(address, "00", undefined, 2)]),
      address,
    );
    expect(found.map((p) => p.receipt)).toEqual([receipt]);
  });
});

describe("errors", () => {
  it("explains a script rejection", () => {
    const wrapped = wrapBuildError("charge", Object.assign(new Error("boom"), { code: "EVALUATION_FAILED" }));
    expect(wrapped).toBeInstanceOf(AllowanceError);
    expect(wrapped.code).toBe("TX_REJECTED");
  });
});
