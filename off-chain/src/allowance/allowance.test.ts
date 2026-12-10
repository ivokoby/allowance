import { deserializeDatum, serializeData, type UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  balanceOf,
  chargeStatus,
  findAccounts,
  listAccounts,
  listReceipts,
  matchesPlan,
  merchantSubscriptions,
  planSubscriptions,
  verifyAccount,
} from "./accounts.js";
import { hasBundledBlueprint } from "./blueprint.js";
import {
  type AccountState,
  accountKey,
  decodeReceipt,
  decodeState,
  decodeTable,
  decodeWalletDatum,
  receiptToData,
  stateToData,
  tableToData,
  walletDatumDataFor,
} from "./codec.js";
import { AllowanceError, wrapBuildError } from "./errors.js";
import { availableNow, chargeWindow, nextState, periodEnd, spentThisPeriod } from "./period.js";
import {
  checkNewAllowance,
  checkPlan,
  deriveMerchant,
  enterpriseAddressOf,
  planAllowance,
  protocolOf,
  REFERENCE_HOLDER_SCRIPT,
  testToken,
  unitOf,
} from "./scripts.js";
import { accountMinLovelace, attachedOr } from "./transactions.js";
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
    address: enterpriseAddressOf("77".repeat(28), 0),
    settingsSeed: { txHash: "22".repeat(32), outputIndex: 0 },
  },
  token: testToken(),
  price: 10_000_000n,
  interval: 300_000,
};
const ref: AccountRef = { seed: { txHash: "33".repeat(32), outputIndex: 1 } };
const otherRef: AccountRef = { seed: { txHash: "33".repeat(32), outputIndex: 2 } };
const START = 1_700_000_000_000;

const subscription: Allowance = { ...planAllowance(plan, 0), anchor: START, period: 0, accSpend: 0n };
const agentRow: Allowance = {
  label: "research-agent",
  spender: { kind: "key", hash: AGENT },
  recipient: enterpriseAddressOf("88".repeat(28), 0),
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

  it("round-trips an account's state: owner, seed and table", () => {
    for (const owner of [{ kind: "key", hash: OWNER }, { kind: "script", hash: AGENT }] as const) {
      const state: AccountState = { owner, seed: ref.seed, allowances: [subscription, agentRow] };
      expect(decodeState(deserializeDatum(serializeData(stateToData(state))), 0)).toEqual(state);
    }
    // A bare table is not a state.
    expect(() => decodeState(deserializeDatum(serializeData(tableToData([subscription]))), 0)).toThrow();
  });

  it("round-trips a receipt", () => {
    const receipt = { account: ref.seed, label: "pro", period: START + 300_000 };
    expect(decodeReceipt(serializeData(receiptToData(receipt)))).toEqual(receipt);
    expect(decodeReceipt(serializeData(tableToData([subscription])))).toBeNull();
    expect(decodeReceipt("00")).toBeNull();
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

function accountUtxo(rows: Allowance[], tusd = 30_000_000n, of: AccountRef = ref, owner = OWNER, ix = 0): UTxO {
  const p = protocolOf(0);
  const state: AccountState = { owner: { kind: "key", hash: owner }, seed: of.seed, allowances: rows };
  return at(
    p.accountAddress,
    serializeData(walletDatumDataFor(p, state)),
    [
      { unit: "lovelace", quantity: "3000000" },
      { unit: p.nftUnit, quantity: "1" },
      { unit: unitOf(testToken()), quantity: tusd.toString() },
    ],
    ix,
  );
}

describe.skipIf(!hasBundledBlueprint())("account derivation and verification", () => {
  it("derives one protocol per network: the same scripts for every account", () => {
    const a = protocolOf(0);
    expect(protocolOf(0)).toBe(a);
    expect(a.accountHash).toMatch(/^[0-9a-f]{56}$/);
    expect(a.rulesHash).not.toBe(a.accountHash);
    expect(a.nftUnit.startsWith(a.accountHash)).toBe(true);
    // Mainnet has the same hashes at other addresses.
    const main = protocolOf(1);
    expect(main.accountHash).toBe(a.accountHash);
    expect(main.rulesHash).toBe(a.rulesHash);
    expect(main.accountAddress).not.toBe(a.accountAddress);
    // Attached unless a reference output is given.
    expect(attachedOr(a).account).toBe(a.accountScript);
    expect(REFERENCE_HOLDER_SCRIPT).toMatchObject({ type: "all" });
  });

  it("sizes the account's lovelace for its largest state", () => {
    const p = protocolOf(0);
    const empty: AccountState = { owner: { kind: "key", hash: OWNER }, seed: ref.seed, allowances: [] };
    const one = accountMinLovelace(p, { ...empty, allowances: [subscription] });
    const two = accountMinLovelace(p, { ...empty, allowances: [subscription, agentRow] });
    expect(accountMinLovelace(p, empty)).toBeLessThan(one);
    expect(one).toBeLessThan(two);
    // A charge fills in the period and the amount: the minimum already covers it.
    const charged = { ...subscription, period: START + 300_000, accSpend: plan.price };
    expect(accountMinLovelace(p, { ...empty, allowances: [charged] })).toBe(one);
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

  it("reads an account at the shared address", async () => {
    const result = await verifyAccount(fakeFetcher([accountUtxo([subscription, agentRow])]), ref, 0);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.view.owner).toEqual({ kind: "key", hash: OWNER });
      expect(balanceOf(result.view, testToken())).toBe(30_000_000n);
      expect(result.view.balances).toEqual({ [unitOf(testToken())]: 30_000_000n });
      expect(result.view.allowances).toEqual([subscription, agentRow]);
      expect(planSubscriptions(result.view, plan, 0).map((s) => s.index)).toEqual([0]);
    }
  });

  it("ignores anything at the address that is not an account", async () => {
    const p = protocolOf(0);
    const state: AccountState = { owner: { kind: "key", hash: OWNER }, seed: ref.seed, allowances: [subscription] };
    const datum = serializeData(walletDatumDataFor(p, state));
    const nft = { unit: p.nftUnit, quantity: "1" };
    const ada = { unit: "lovelace", quantity: "3000000" };
    const other = "99".repeat(28);
    const junk = [
      // The right datum without the NFT: anyone can send that.
      at(p.accountAddress, datum, [ada], 1),
      // The NFT with another script as the spender rule, or as the deposit rule.
      at(p.accountAddress, serializeData(walletDatumDataFor({ ...p, rulesHash: other }, state)), [ada, nft], 2),
      at(
        p.accountAddress,
        serializeData({ alternative: 0, fields: [new Map([[p.rulesHash, stateToData(state)]]), new Map([[other, 0]])] } as never),
        [ada, nft],
        3,
      ),
      // The NFT with a state that cannot be read, or with no datum.
      at(
        p.accountAddress,
        serializeData({ alternative: 0, fields: [new Map([[p.rulesHash, tableToData([subscription])]]), new Map([[p.rulesHash, 0]])] } as never),
        [ada, nft],
        4,
      ),
      at(p.accountAddress, "00", [ada, nft], 5),
      // A look-alike somewhere else.
      at(plan.merchant.address, datum, [ada, nft], 6),
    ];
    expect(await listAccounts(fakeFetcher(junk), 0)).toEqual([]);
    expect(await verifyAccount(fakeFetcher(junk), ref, 0)).toMatchObject({ ok: false, code: "WALLET_NOT_FOUND" });
    expect(() => decodeWalletDatum("00")).toThrow();
    // With a real one among them, only that one is listed.
    const found = await listAccounts(fakeFetcher([...junk, accountUtxo([subscription])]), 0);
    expect(found.map((a) => accountKey(a.ref))).toEqual([accountKey(ref)]);
  });

  it("reports a closed or missing account", async () => {
    expect(await verifyAccount(fakeFetcher([]), ref, 0)).toMatchObject({ ok: false, code: "WALLET_NOT_FOUND" });
    expect(await verifyAccount(fakeFetcher([accountUtxo([subscription])]), otherRef, 0)).toMatchObject({ ok: false });
  });

  it("finds an owner's accounts by the owner the account names", async () => {
    const fetcher = fakeFetcher([accountUtxo([subscription]), accountUtxo([agentRow], 5_000_000n, otherRef, AGENT, 1)]);
    expect((await findAccounts(fetcher, OWNER, 0)).map((a) => a.ref)).toEqual([ref]);
    expect((await findAccounts(fetcher, AGENT, 0)).map((a) => a.ref)).toEqual([otherRef]);
    expect(await findAccounts(fetcher, MERCHANT_KEY, 0)).toEqual([]);
  });

  it("lists a merchant's subscriptions from the accounts themselves", async () => {
    const fetcher = fakeFetcher([
      accountUtxo([agentRow, subscription]),
      accountUtxo([agentRow], 5_000_000n, otherRef, AGENT, 1), // an account with no row for this merchant
    ]);
    const found = await merchantSubscriptions(fetcher, [plan], 0);
    expect(found.subscriptions.map((s) => [accountKey(s.account.ref), s.index, s.plan.id])).toEqual([[accountKey(ref), 1, "pro"]]);
    expect(found.accounts.map((a) => a.ref)).toEqual([ref]);
    expect((await merchantSubscriptions(fetcher, [], 0)).subscriptions).toEqual([]);
    // Another price is another plan: the row does not match.
    expect((await merchantSubscriptions(fetcher, [{ ...plan, price: plan.price + 1n }], 0)).subscriptions).toEqual([]);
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
    const receipt = { account: ref.seed, label: "pro", period: START + 300_000 };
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
