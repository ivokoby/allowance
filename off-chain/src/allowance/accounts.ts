// Reading accounts back from the chain: find them through pointers (the
// owner's side) and notices (the merchant's side), and verify each one by
// re-deriving its scripts. A notice, a pointer, a wallet datum or anything
// else read from the chain is never trusted on its own.

import type { IFetcher, UTxO } from "@meshsdk/core";

import { quantityOf, withInlineDatumOnly } from "./chain.js";
import { accountKey, decodeAccountRef, decodeReceipt, decodeTable, decodeWalletDatum, isZero } from "./codec.js";
import { AllowanceError } from "./errors.js";
import { availableNow, chargeWindow, nextPeriodStart, periodEnd } from "./period.js";
import {
  type AccountScripts,
  deriveAccount,
  deriveMerchant,
  noticeAddressOf,
  pointerAddressOf,
  unitOf,
} from "./scripts.js";
import type { AccountRef, Allowance, MerchantRef, NewAllowance, Plan, Receipt } from "./types.js";

/** An account as it is on chain right now, checked against its reference. */
export interface AccountView {
  ref: AccountRef;
  scripts: AccountScripts;
  utxo: UTxO;
  /** Token units in the account. */
  balance: bigint;
  /** Lovelace in the account UTxO (returned when the account is closed, with the rule deposits). */
  lovelace: bigint;
  /** The table, in on-chain order: a charge names a row by its position here. */
  allowances: Allowance[];
}

export type AccountVerification =
  | { ok: true; view: AccountView }
  | { ok: false; code: "WALLET_NOT_FOUND" | "RULES_MODIFIED"; reason: string; scripts: AccountScripts };

/**
 * Check that the account a reference points to exists and carries exactly the
 * expected rules: the `allowances` rule derived for this account as its only
 * spender, with a readable table, and the token deposit rule as its only
 * depositor. An account created with other scripts or parameters fails here.
 */
export async function verifyAccount(
  fetcher: IFetcher,
  ref: AccountRef,
  networkId: number,
): Promise<AccountVerification> {
  const scripts = deriveAccount(ref, networkId);
  const utxos = await fetcher.fetchAddressUTxOs(scripts.accountAddress, scripts.nftUnit);
  const found = utxos.find((u) => quantityOf(u, scripts.nftUnit) === 1n);
  if (!found) {
    return { ok: false, code: "WALLET_NOT_FOUND", reason: "No account at the derived address (closed or never created)", scripts };
  }
  const fail = (reason: string): AccountVerification => ({ ok: false, code: "RULES_MODIFIED", reason, scripts });
  const utxo = withInlineDatumOnly(found);

  const cbor = utxo.output.plutusData;
  if (!cbor) return fail("The account UTxO has no inline datum");
  let allowances: Allowance[];
  try {
    const datum = decodeWalletDatum(cbor);
    if (datum.spenders.length !== 1 || datum.spenders[0]!.scriptHash !== scripts.rulesHash) {
      return fail("The account's spending rule is not the allowances rule");
    }
    if (datum.depositors.length !== 1 || datum.depositors[0]!.scriptHash !== scripts.depositHash) {
      return fail("The account's deposit rule is not the expected one");
    }
    if (!isZero(datum.depositors[0]!.data)) return fail("The deposit rule holds unexpected data");
    allowances = decodeTable(datum.spenders[0]!.data, networkId);
  } catch (error) {
    return fail(`The account datum cannot be read: ${(error as Error).message}`);
  }

  return {
    ok: true,
    view: {
      ref,
      scripts,
      utxo,
      balance: quantityOf(utxo, scripts.tokenUnit),
      lovelace: quantityOf(utxo, "lovelace"),
      allowances,
    },
  };
}

/** Like `verifyAccount`, but throws an AllowanceError when it fails. */
export async function loadAccount(fetcher: IFetcher, ref: AccountRef, networkId: number): Promise<AccountView> {
  const result = await verifyAccount(fetcher, ref, networkId);
  if (!result.ok) throw new AllowanceError(result.code, result.reason);
  return result.view;
}

/**
 * Wait until an account can be read and verified and, with `until`, shows what
 * a transaction just did. Public indexers can lag a few seconds behind a
 * confirmed transaction, and an asset-filtered address query sometimes more
 * than a plain one.
 */
export async function awaitAccount(
  fetcher: IFetcher,
  ref: AccountRef,
  networkId: number,
  options: { timeoutMs?: number; pollMs?: number; until?: (view: AccountView) => boolean } = {},
): Promise<AccountView> {
  const { timeoutMs = 120_000, pollMs = 4_000, until } = options;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let result: AccountVerification | undefined;
    try {
      result = await verifyAccount(fetcher, ref, networkId);
    } catch {
      // a failed request: try again
    }
    if (result?.ok && (!until || until(result.view))) return result.view;
    if (result && !result.ok && result.code === "RULES_MODIFIED") throw new AllowanceError(result.code, result.reason);
    if (Date.now() > deadline) {
      throw new AllowanceError("WALLET_NOT_FOUND", "The account did not show the expected state in time");
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

// ---------------------------------------------------- pointers and notices

/** Every well-formed account reference at `address`, once per account. */
async function accountRefsAt(fetcher: IFetcher, address: string): Promise<Array<{ ref: AccountRef; utxo: UTxO }>> {
  const utxos = await fetcher.fetchAddressUTxOs(address);
  const seen = new Set<string>();
  const found: Array<{ ref: AccountRef; utxo: UTxO }> = [];
  for (const utxo of utxos) {
    const ref = utxo.output.plutusData ? decodeAccountRef(utxo.output.plutusData) : null;
    if (!ref || seen.has(accountKey(ref))) continue;
    seen.add(accountKey(ref));
    found.push({ ref, utxo });
  }
  return found;
}

/**
 * The pointers at an owner's pointer address: the accounts this key opened,
 * from any device. Only pointers naming `owner` count, and they are not
 * verified yet: pass each to `verifyAccount`, or use `findAccounts`.
 */
export async function listPointers(
  fetcher: IFetcher,
  owner: string,
  networkId: number,
): Promise<Array<{ ref: AccountRef; utxo: UTxO }>> {
  const found = await accountRefsAt(fetcher, pointerAddressOf(owner, networkId));
  return found.filter((p) => p.ref.owner === owner);
}

/** The open, verified accounts of `owner`. */
export async function findAccounts(fetcher: IFetcher, owner: string, networkId: number): Promise<AccountView[]> {
  const pointers = await listPointers(fetcher, owner, networkId);
  const results = await Promise.all(pointers.map((p) => verifyAccount(fetcher, p.ref, networkId)));
  return results.flatMap((r) => (r.ok ? [r.view] : []));
}

/**
 * The accounts that left a notice at a merchant's notice address. Not
 * verified: a notice costs its sender a deposit but proves nothing.
 */
export async function listNotices(
  fetcher: IFetcher,
  merchant: Pick<MerchantRef, "keyHash">,
  networkId: number,
): Promise<AccountRef[]> {
  return (await accountRefsAt(fetcher, noticeAddressOf(merchant.keyHash, networkId))).map((n) => n.ref);
}

// ------------------------------------------------------------ subscriptions

const sameToken = (a: Allowance["token"], b: Allowance["token"]) => unitOf(a) === unitOf(b);

const sameSpender = (a: Allowance["spender"], b: Allowance["spender"]) =>
  a.kind === b.kind && (a.kind === "key" ? a.hash === (b as typeof a).hash : a.settingsPolicy === (b as typeof a).settingsPolicy);

/** Two rows grant the same thing (their state aside). */
export function sameTerms(a: NewAllowance, b: NewAllowance): boolean {
  return (
    a.label === b.label &&
    sameSpender(a.spender, b.spender) &&
    a.recipient === b.recipient &&
    sameToken(a.token, b.token) &&
    a.maxSpend === b.maxSpend &&
    a.interval === b.interval
  );
}

/**
 * A row is a subscription to `plan`: charged by the members of the merchant's
 * Settings, paid to the merchant's address, at the plan's price and period.
 */
export function matchesPlan(row: Allowance, plan: Plan, networkId: number): boolean {
  return (
    row.label === plan.id &&
    row.spender.kind === "members" &&
    row.spender.settingsPolicy === deriveMerchant(plan.merchant, networkId).settingsPolicy &&
    row.recipient === plan.merchant.address &&
    sameToken(row.token, plan.token) &&
    row.maxSpend === plan.price &&
    row.interval === plan.interval
  );
}

/** One subscription: a row of an account that matches a plan. */
export interface SubscriptionView {
  plan: Plan;
  account: AccountView;
  /** Position of the row in the account's table. */
  index: number;
  row: Allowance;
}

/** The rows of an account that are subscriptions to `plan`, oldest first. */
export function planSubscriptions(account: AccountView, plan: Plan, networkId: number): SubscriptionView[] {
  return account.allowances
    .map((row, index) => ({ plan, account, index, row }))
    .filter((s) => matchesPlan(s.row, plan, networkId))
    .sort((a, b) => a.row.anchor - b.row.anchor);
}

/** A stable name for a subscription: account seed, plan and start. */
export const subscriptionKey = (s: Pick<SubscriptionView, "account" | "row">): string =>
  `${accountKey(s.account.ref)}/${s.row.label}@${s.row.anchor}`;

/**
 * Everything a merchant can charge: the verified accounts that left a notice,
 * and in them the rows that match one of the merchant's `plans`.
 */
export async function merchantSubscriptions(
  fetcher: IFetcher,
  plans: Plan[],
  networkId: number,
): Promise<{ subscriptions: SubscriptionView[]; accounts: AccountView[]; closed: AccountRef[] }> {
  const merchant = plans[0]?.merchant;
  if (!merchant) return { subscriptions: [], accounts: [], closed: [] };
  const refs = await listNotices(fetcher, merchant, networkId);
  const results = await Promise.all(
    refs.map(async (ref) => {
      try {
        return { ref, result: await verifyAccount(fetcher, ref, networkId) };
      } catch {
        return { ref, result: null };
      }
    }),
  );
  const accounts: AccountView[] = [];
  const closed: AccountRef[] = [];
  const subscriptions: SubscriptionView[] = [];
  for (const { ref, result } of results) {
    if (!result) continue;
    if (!result.ok) {
      if (result.code === "WALLET_NOT_FOUND") closed.push(ref);
      continue;
    }
    accounts.push(result.view);
    for (const plan of plans) subscriptions.push(...planSubscriptions(result.view, plan, networkId));
  }
  return { subscriptions, accounts, closed };
}

/** Can a row's spender charge it at `now`, and how much? */
export type ChargeStatus =
  | { due: true; amount: bigint; periodEnd: number }
  | {
      due: false;
      reason: "NOT_STARTED" | "ALREADY_CHARGED" | "INSUFFICIENT_BALANCE" | "WINDOW_TOO_SHORT";
      /** When the next charge can happen (start of the next period, or of the row). */
      nextAt: number;
    };

/**
 * A subscription charge is all or nothing: the full price once per period,
 * only when the account holds at least that much.
 */
export function chargeStatus(row: Allowance, balance: bigint, now: number, slotLengthMs = 1000): ChargeStatus {
  const { anchor, interval, maxSpend } = row;
  if (now < anchor) return { due: false, reason: "NOT_STARTED", nextAt: anchor };
  const end = periodEnd(anchor, interval, now);
  const available = availableNow(anchor, interval, maxSpend, row, now);
  if (available < maxSpend) return { due: false, reason: "ALREADY_CHARGED", nextAt: nextPeriodStart(anchor, interval, now) };
  if (balance < maxSpend) return { due: false, reason: "INSUFFICIENT_BALANCE", nextAt: end };
  if (!chargeWindow(anchor, interval, now, slotLengthMs)) {
    return { due: false, reason: "WINDOW_TOO_SHORT", nextAt: end };
  }
  return { due: true, amount: maxSpend, periodEnd: end };
}

// ---------------------------------------------------------------- receipts

/** A payment received and not spent yet: its receipt and what it carries. */
export interface ReceivedPayment {
  receipt: Receipt;
  utxo: UTxO;
}

/**
 * The payments sitting at `address`: every UTxO whose inline datum is a
 * receipt. Each names the account, the row and the period it paid for.
 */
export async function listReceipts(fetcher: IFetcher, address: string): Promise<ReceivedPayment[]> {
  const utxos = await fetcher.fetchAddressUTxOs(address);
  return utxos.flatMap((utxo) => {
    const receipt = utxo.output.plutusData ? decodeReceipt(utxo.output.plutusData) : null;
    return receipt ? [{ receipt, utxo }] : [];
  });
}
