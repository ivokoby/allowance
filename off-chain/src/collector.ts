// The collector: the merchant's backend that charges subscriptions when they
// are due. Cardano scripts never run by themselves, so someone has to submit
// each charge; the collector does it with the merchant's key, which can only
// charge within each subscription's rules and only to the merchant's address.

import { existsSync, readFileSync, writeFileSync } from "node:fs";

import type { IFetcher } from "@meshsdk/core";

import { AllowanceError } from "./allowance/errors.js";
import { awaitTx, chainTime } from "./allowance/chain.js";
import { chargeStatus, listNotices, verifySubscription } from "./allowance/subscriptions.js";
import { charge, type TxContext } from "./allowance/transactions.js";
import type { Plan, SubscriptionRef } from "./allowance/types.js";

export interface CollectorRecord {
  /** Last result per subscription (keyed by seed `txHash#index`). */
  subscriptions: Record<
    string,
    { planId: string; status: string; lastCharge?: { txHash: string; at: number; amount: string }; note?: string }
  >;
}

export interface CollectorOptions {
  ctx: TxContext;
  fetcher: IFetcher;
  networkId: number;
  plans: Plan[];
  /** Where to keep what the collector has seen and done (JSON). */
  statePath?: string;
  log?: (line: string) => void;
}

const keyOf = (ref: SubscriptionRef) => `${ref.seed.txHash}#${ref.seed.outputIndex}`;

function loadRecord(path?: string): CollectorRecord {
  if (path && existsSync(path)) return JSON.parse(readFileSync(path, "utf-8")) as CollectorRecord;
  return { subscriptions: {} };
}

/**
 * One pass: read the notices of every plan, verify each subscription, and
 * charge the ones that are due, one at a time (each charge waits for its
 * confirmation, so the next one never reuses the merchant's spent UTxOs).
 * Errors are logged and the pass goes on with the next subscription.
 */
export async function collectOnce(options: CollectorOptions): Promise<{ charged: number; checked: number }> {
  const { ctx, fetcher, networkId, plans, statePath } = options;
  const log = options.log ?? ((line: string) => console.log(line));
  const record = loadRecord(statePath);
  const byId = new Map(plans.map((p) => [p.id, p]));
  const merchant = plans[0]?.merchant;
  if (!merchant) return { charged: 0, checked: 0 };

  let charged = 0;
  let checked = 0;
  const notices = await listNotices(fetcher, merchant, networkId, { planIds: [...byId.keys()] });
  for (const { ref } of notices) {
    const plan = byId.get(ref.planId)!;
    const key = keyOf(ref);
    const entry = (record.subscriptions[key] ??= { planId: ref.planId, status: "new" });
    if (entry.status === "closed" || entry.status === "rules-modified") continue;
    checked++;
    try {
      const verified = await verifySubscription(fetcher, plan, ref, networkId);
      if (!verified.ok) {
        entry.status = verified.code === "WALLET_NOT_FOUND" ? "closed" : "rules-modified";
        entry.note = verified.reason;
        log(`· ${key.slice(0, 12)}… ${ref.planId}: ${verified.reason}; not charging it anymore`);
        continue;
      }
      const status = chargeStatus(verified.view, await chainTime(fetcher));
      if (!status.due) {
        entry.status = status.reason === "INSUFFICIENT_BALANCE" ? "payment-pending" : "active";
        continue;
      }
      const result = await charge(ctx, plan, ref);
      await result.built.sign();
      await result.built.submit();
      await awaitTx(fetcher, result.built.txHash, { address: verified.view.scripts.walletAddress });
      charged++;
      entry.status = "active";
      entry.lastCharge = { txHash: result.built.txHash, at: Date.now(), amount: result.amount.toString() };
      delete entry.note;
      log(`✓ charged ${result.amount} units to ${key.slice(0, 12)}… (${ref.planId}): tx ${result.built.txHash}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      entry.note = message.slice(0, 300);
      if (error instanceof AllowanceError && (error.code === "NOT_DUE" || error.code === "WINDOW_TOO_SHORT")) continue;
      log(`✗ ${key.slice(0, 12)}… (${ref.planId}): ${message}`);
    }
  }
  if (statePath) writeFileSync(statePath, `${JSON.stringify(record, null, 2)}\n`);
  return { charged, checked };
}

/** Run `collectOnce` every `pollMs` until the process stops. */
export async function runCollector(options: CollectorOptions & { pollMs?: number }): Promise<never> {
  const pollMs = options.pollMs ?? 20_000;
  const log = options.log ?? ((line: string) => console.log(line));
  log(`Collector running: ${options.plans.length} plan(s), checking every ${Math.round(pollMs / 1000)} s. Ctrl-C to stop.`);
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
