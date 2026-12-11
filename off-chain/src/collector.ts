// The collector: the merchant's backend that charges subscriptions when they
// are due. Cardano scripts never run by themselves, so someone has to submit
// each charge. The collector does it with one of the merchant's charging keys:
// a hot key that can only charge within each subscription's budget, and only
// to the merchant's payout address. If it leaks, the merchant replaces it in
// its Settings and nothing else changes.
//
// Nothing here touches the file system or the process, so the same pass runs
// in Node (the CLI) and in a scheduled worker (../collector-worker).

import type { IFetcher } from "@meshsdk/core";

import { balanceOf, chargeStatus, listAccounts, merchantSubscriptions, subscriptionKey } from "./allowance/accounts.js";
import { awaitTx, chainTime } from "./allowance/chain.js";
import { accountKey } from "./allowance/codec.js";
import { AllowanceError } from "./allowance/errors.js";
import { readDirectory, profilePlans } from "./allowance/directory.js";
import { protocolOf } from "./allowance/scripts.js";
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
  /** Where to keep what the collector has seen and done, if anywhere. */
  state?: { load(): CollectorRecord; save(record: CollectorRecord): void };
  /**
   * Stop starting charges after this long (ms). A host that limits how long a
   * run may take sets it; what is left is charged on the next pass.
   */
  budgetMs?: number;
  /** How long to wait for each charge to confirm (ms, default 240 000). */
  confirmTimeoutMs?: number;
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

/**
 * One pass: read every open account, pick the rows that are subscriptions to
 * one of `plans`, and charge those that are due, one at a time (each charge waits for its
 * confirmation, so the next one never reuses spent UTxOs: neither the
 * collector's own nor an account's, when it holds two due subscriptions).
 * Errors are logged and the pass goes on with the next subscription.
 */
export async function collectOnce(options: CollectorOptions): Promise<{ charged: number; checked: number }> {
  const { ctx, fetcher, networkId, state } = options;
  const startedAt = Date.now();
  const plans = typeof options.plans === "function" ? await options.plans() : options.plans;
  const log = options.log ?? ((line: string) => console.log(line));
  const record = state?.load() ?? { subscriptions: {} };

  let charged = 0;
  let checked = 0;
  // One read of the account address serves every merchant and plan.
  const accounts = await listAccounts(fetcher, networkId);
  const { subscriptions } = await merchantSubscriptions(fetcher, plans, networkId, accounts);
  // An account changes with every charge: remember which ones this pass touched.
  const touched = new Set<string>();
  for (const subscription of subscriptions) {
    const { plan, account, row } = subscription;
    const key = subscriptionKey(subscription);
    const short = `${key.slice(0, 10)}… ${plan.id}`;
    const entry = (record.subscriptions[key] ??= { planId: plan.id, status: "new" });
    checked++;
    try {
      const status = chargeStatus(row, balanceOf(account, row.token), await chainTime(fetcher));
      if (!status.due) {
        entry.status = status.reason === "INSUFFICIENT_BALANCE" ? "payment-pending" : "active";
        continue;
      }
      if (touched.has(accountKey(account.ref))) continue; // next pass, on the account's new UTxO
      if (options.budgetMs !== undefined && Date.now() - startedAt > options.budgetMs) continue; // next pass
      const result = await charge(ctx, plan, account.ref, { anchor: row.anchor, view: account });
      await result.built.sign();
      await result.built.submit();
      touched.add(accountKey(account.ref));
      let confirmed = true;
      try {
        await awaitTx(fetcher, result.built.txHash, { address: protocolOf(networkId).accountAddress, timeoutMs: options.confirmTimeoutMs });
      } catch {
        confirmed = false;
      }
      charged++;
      entry.status = "active";
      entry.lastCharge = { txHash: result.built.txHash, at: Date.now(), amount: result.amount.toString() };
      delete entry.note;
      log(`✓ charged ${result.amount} units to ${short}: tx ${result.built.txHash}${confirmed ? "" : " (submitted, not confirmed yet)"}`);
      // Until it confirms, the payer's own UTxOs are unknown: leave the rest to the next pass.
      if (!confirmed) break;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      entry.note = message.slice(0, 300);
      if (error instanceof AllowanceError && (error.code === "NOT_DUE" || error.code === "WINDOW_TOO_SHORT")) continue;
      log(`✗ ${short}: ${message}`);
    }
  }
  state?.save(record);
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
