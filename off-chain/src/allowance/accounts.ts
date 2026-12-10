// Reading accounts back from the chain. Every account is a UTxO at the one
// account address, so finding them is a single query: an owner's accounts are
// those that name the owner, a merchant's subscribers are those with a row
// that matches one of its plans. Nothing read here is trusted on its own:
// a UTxO counts as an account only when it carries the account NFT (which
// proves it was created through the validator) and lists the `allowances`
// rule, and nothing else, as its spender and depositor.

import type { IFetcher, UTxO } from "@meshsdk/core";

import { quantityOf, withInlineDatumOnly } from "./chain.js";
import { accountKey, decodeReceipt, decodeState, decodeWalletDatum, isZero } from "./codec.js";
import { AllowanceError } from "./errors.js";
import { availableNow, chargeWindow, nextPeriodStart, periodEnd } from "./period.js";
import { deriveMerchant, type Protocol, protocolOf, unitOf } from "./scripts.js";
import type { AccountRef, Allowance, NewAllowance, Owner, Plan, Receipt, TokenRef } from "./types.js";

/** An account as it is on chain right now. */
export interface AccountView {
  ref: AccountRef;
  owner: Owner;
  utxo: UTxO;
  /** Lovelace in the account UTxO (returned when the account is closed). */
  lovelace: bigint;
  /** Tokens in the account by unit, the account NFT aside. */
  balances: Record<string, bigint>;
  /** The table, in on-chain order: a charge names a row by its position here. */
  allowances: Allowance[];
}

/** Units of `token` an account holds. */
export const balanceOf = (view: Pick<AccountView, "balances">, token: TokenRef): bigint =>
  view.balances[unitOf(token)] ?? 0n;

/**
 * Read a UTxO at the account address as an account. Null when it is not one:
 * no NFT, another set of rules, or a datum that cannot be read.
 */
export function readAccount(protocol: Protocol, found: UTxO): AccountView | null {
  if (found.output.address !== protocol.accountAddress) return null;
  if (quantityOf(found, protocol.nftUnit) !== 1n) return null;
  const utxo = withInlineDatumOnly(found);
  const cbor = utxo.output.plutusData;
  if (!cbor) return null;
  try {
    const datum = decodeWalletDatum(cbor);
    if (datum.spenders.length !== 1 || datum.spenders[0]!.scriptHash !== protocol.rulesHash) return null;
    if (datum.depositors.length !== 1 || datum.depositors[0]!.scriptHash !== protocol.rulesHash) return null;
    if (!isZero(datum.depositors[0]!.data)) return null;
    const state = decodeState(datum.spenders[0]!.data, protocol.networkId);
    const balances: Record<string, bigint> = {};
    for (const asset of utxo.output.amount) {
      if (asset.unit !== "lovelace" && asset.unit !== protocol.nftUnit) balances[asset.unit] = BigInt(asset.quantity);
    }
    return {
      ref: { seed: state.seed },
      owner: state.owner,
      utxo,
      lovelace: quantityOf(utxo, "lovelace"),
      balances,
      allowances: state.allowances,
    };
  } catch {
    return null;
  }
}

/** Every open account on the network. */
export async function listAccounts(fetcher: IFetcher, networkId: number): Promise<AccountView[]> {
  const protocol = protocolOf(networkId);
  const utxos = await fetcher.fetchAddressUTxOs(protocol.accountAddress);
  return utxos.flatMap((utxo) => readAccount(protocol, utxo) ?? []);
}

export type AccountVerification =
  | { ok: true; view: AccountView }
  | { ok: false; code: "WALLET_NOT_FOUND"; reason: string };

/** Find the open account a reference names. */
export async function verifyAccount(
  fetcher: IFetcher,
  ref: AccountRef,
  networkId: number,
): Promise<AccountVerification> {
  const key = accountKey(ref);
  const view = (await listAccounts(fetcher, networkId)).find((account) => accountKey(account.ref) === key);
  if (!view) return { ok: false, code: "WALLET_NOT_FOUND", reason: "There is no such account (closed or never opened)" };
  return { ok: true, view };
}

/** Like `verifyAccount`, but throws an AllowanceError when it fails. */
export async function loadAccount(fetcher: IFetcher, ref: AccountRef, networkId: number): Promise<AccountView> {
  const result = await verifyAccount(fetcher, ref, networkId);
  if (!result.ok) throw new AllowanceError(result.code, result.reason);
  return result.view;
}

/**
 * Wait until an account can be read and, with `until`, shows what a
 * transaction just did. Public indexers can lag a few seconds behind a
 * confirmed transaction.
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
    if (Date.now() > deadline) {
      throw new AllowanceError("WALLET_NOT_FOUND", "The account did not show the expected state in time");
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** The open accounts a payment key owns. */
export async function findAccounts(fetcher: IFetcher, owner: string, networkId: number): Promise<AccountView[]> {
  return (await listAccounts(fetcher, networkId)).filter((a) => a.owner.kind === "key" && a.owner.hash === owner);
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
 * Everything `plans` can charge: in every open account, the rows that match
 * one of them. Pass `accounts` to reuse a listing.
 */
export async function merchantSubscriptions(
  fetcher: IFetcher,
  plans: Plan[],
  networkId: number,
  accounts?: AccountView[],
): Promise<{ subscriptions: SubscriptionView[]; accounts: AccountView[] }> {
  if (plans.length === 0) return { subscriptions: [], accounts: [] };
  const all = accounts ?? (await listAccounts(fetcher, networkId));
  const subscriptions: SubscriptionView[] = [];
  const subscribed: AccountView[] = [];
  for (const account of all) {
    const found = plans.flatMap((plan) => planSubscriptions(account, plan, networkId));
    if (found.length > 0) subscribed.push(account);
    subscriptions.push(...found);
  }
  return { subscriptions, accounts: subscribed };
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
