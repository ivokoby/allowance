// The collector: the merchant's backend that charges subscriptions when they
// are due. Cardano scripts never run by themselves, so someone has to submit
// each charge. The collector does it with one of the merchant's charging keys:
// a hot key that can only charge within each subscription's budget, and only
// to the merchant's payout address. If it leaks, the merchant replaces it in
// its Settings and nothing else changes.

import { existsSync, readFileSync, writeFileSync } from "node:fs";

import type { IFetcher } from "@meshsdk/core";

import { chargeStatus, merchantSubscriptions, subscriptionKey } from "./allowance/accounts.js";
import { awaitTx, chainTime } from "./allowance/chain.js";
import { accountKey } from "./allowance/codec.js";
import { AllowanceError } from "./allowance/errors.js";
import { readDirectory, profilePlans } from "./allowance/directory.js";
import { charge, payerIdentity, readChargeKeys, type TxContext } from "./allowance/transactions.js";
import type { Plan } from "./allowance/types.js";

export interface CollectorRecord {
  /** Last result per subscription (keyed by `seed/plan@start`). */
  subscriptions: Record<
    string,
    { planId: string; status: string; lastCharge?: { txHash: string; at: number; amount: string }; note?: string }
  >;
}

export interface CollectorOptions {
  ctx: TxContext;
  fetcher: IFetcher;
  networkId: number;
  /** The plans to charge, or how to find them at the start of each pass. */
  plans: Plan[] | (() => Promise<Plan[]>);
  /** Where to keep what the collector has seen and done (JSON). */
  statePath?: string;
  log?: (line: string) => void;
}

/**
 * The plans of every merchant in the directory that lists the payer's key as
 * one of its charging keys: what a collector serving several merchants (a
 * hosted collector) has to charge. A merchant opts in by adding the key to its
 * Settings, and out by removing it.
 */
export async function servedPlans(ctx: TxContext, fetcher: IFetcher, networkId: number): Promise<Plan[]> {
  const { keyHash } = await payerIdentity(ctx);
  const entries = await readDirectory(fetcher, networkId);
  const served = await Promise.all(
    entries.map(async (entry) => {
      try {
        const keys = await readChargeKeys(ctx, entry.profile.merchant);
        return keys.members.includes(keyHash) ? profilePlans(entry.profile) : [];
      } catch {
        return [];
      }
    }),
  );
  return served.flat();
}

function loadRecord(path?: string): CollectorRecord {
  if (path && existsSync(path)) return JSON.parse(readFileSync(path, "utf-8")) as CollectorRecord;
  return { subscriptions: {} };
}

/**
 * One pass: read the accounts that left a notice, verify each, and charge the
 * subscriptions that are due, one at a time (each charge waits for its
 * confirmation, so the next one never reuses spent UTxOs: neither the
 * collector's own nor an account's, when it holds two due subscriptions).
 * Errors are logged and the pass goes on with the next subscription.
 */
export async function collectOnce(options: CollectorOptions): Promise<{ charged: number; checked: number }> {
  const { ctx, fetcher, networkId, statePath } = options;
  const plans = typeof options.plans === "function" ? await options.plans() : options.plans;
  const log = options.log ?? ((line: string) => console.log(line));
  const record = loadRecord(statePath);

  let charged = 0;
  let checked = 0;
  // One collector may serve several merchants: read each one's notices.
  const byMerchant = new Map<string, Plan[]>();
  for (const plan of plans) {
    const key = `${plan.merchant.keyHash}/${plan.merchant.settingsSeed.txHash}#${plan.merchant.settingsSeed.outputIndex}/${plan.merchant.address}`;
    byMerchant.set(key, [...(byMerchant.get(key) ?? []), plan]);
  }
  const subscriptions = (
    await Promise.all([...byMerchant.values()].map((own) => merchantSubscriptions(fetcher, own, networkId)))
  ).flatMap((found) => found.subscriptions);
  // An account changes with every charge: remember which ones this pass touched.
  const touched = new Set<string>();
  for (const subscription of subscriptions) {
    const { plan, account, row } = subscription;
    const key = subscriptionKey(subscription);
    const short = `${key.slice(0, 10)}… ${plan.id}`;
    const entry = (record.subscriptions[key] ??= { planId: plan.id, status: "new" });
    checked++;
    try {
      const status = chargeStatus(row, account.balance, await chainTime(fetcher));
      if (!status.due) {
        entry.status = status.reason === "INSUFFICIENT_BALANCE" ? "payment-pending" : "active";
        continue;
      }
      if (touched.has(accountKey(account.ref))) continue; // next pass, on the account's new UTxO
      const result = await charge(ctx, plan, account.ref, { anchor: row.anchor });
      await result.built.sign();
      await result.built.submit();
      touched.add(accountKey(account.ref));
      await awaitTx(fetcher, result.built.txHash, { address: account.scripts.accountAddress });
      charged++;
      entry.status = "active";
      entry.lastCharge = { txHash: result.built.txHash, at: Date.now(), amount: result.amount.toString() };
      delete entry.note;
      log(`✓ charged ${result.amount} units to ${short}: tx ${result.built.txHash}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      entry.note = message.slice(0, 300);
      if (error instanceof AllowanceError && (error.code === "NOT_DUE" || error.code === "WINDOW_TOO_SHORT")) continue;
      log(`✗ ${short}: ${message}`);
    }
  }
  if (statePath) writeFileSync(statePath, `${JSON.stringify(record, null, 2)}\n`);
  return { charged, checked };
}

/** Run `collectOnce` every `pollMs` until the process stops. */
export async function runCollector(options: CollectorOptions & { pollMs?: number }): Promise<never> {
  const pollMs = options.pollMs ?? 20_000;
  const log = options.log ?? ((line: string) => console.log(line));
  log(`Collector running, checking every ${Math.round(pollMs / 1000)} s. Ctrl-C to stop.`);
  for (;;) {
    try {
      const { charged, checked } = await collectOnce(options);
      if (charged > 0) log(`  pass done: ${charged} charged, ${checked} checked`);
    } catch (error) {
      log(`✗ pass failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
