// A deployment: the public data of one network's Allowance setup (the test
// token, the demo merchant, its plans, and example transactions). It is written
// by `just deploy` to ../deployments/<network>.json, committed (it holds only
// public chain data), and read by the CLI, the collector and the web app.

import { AllowanceError } from "./allowance/errors.js";
import type { AccountRef, MerchantRef, Plan, TokenRef } from "./allowance/types.js";

export interface DeploymentToken extends TokenRef {
  symbol: string;
  decimals: number;
}

export interface DeploymentPlan {
  id: string;
  title: string;
  description?: string;
  /** Token units per period, as a decimal string (JSON has no bigint). */
  price: string;
  /** Period length in ms. */
  interval: number;
  /** How many periods a checkout suggests pre-funding. */
  suggestedPeriods?: number;
}

export interface Deployment {
  network: string;
  token: DeploymentToken;
  merchant: MerchantRef & {
    name: string;
    /** Derived values, stored for people reading the file (and the README). */
    settingsPolicy?: string;
    settingsAddress?: string;
    noticeAddress?: string;
    /** The keys allowed to charge when the file was written (the chain is the source of truth). */
    chargeKeys?: string[];
  };
  plans: DeploymentPlan[];
  /** Hashes of the scripts used, for reference. */
  scripts?: Record<string, string>;
  /** Example transactions on this network, by name. */
  transactions?: Record<string, string>;
  /** Example accounts on this network, by name. */
  accounts?: Record<string, AccountRef>;
}

/** The SDK plans of a deployment. */
export function plansOf(deployment: Deployment): Plan[] {
  const { keyHash, address, settingsSeed } = deployment.merchant;
  return deployment.plans.map((p) => ({
    id: p.id,
    merchant: { keyHash, address, settingsSeed },
    token: { policyId: deployment.token.policyId, assetName: deployment.token.assetName },
    price: BigInt(p.price),
    interval: p.interval,
  }));
}

/** One plan of a deployment, by id. */
export function planOf(deployment: Deployment, id: string): Plan {
  const plan = plansOf(deployment).find((p) => p.id === id);
  if (!plan) {
    throw new AllowanceError(
      "INVALID_INPUT",
      `Unknown plan "${id}" (known: ${deployment.plans.map((p) => p.id).join(", ")})`,
    );
  }
  return plan;
}

/** Check the shape of a deployment read from JSON. */
export function parseDeployment(json: unknown): Deployment {
  const d = json as Deployment;
  const ok =
    d &&
    typeof d.network === "string" &&
    typeof d.token?.policyId === "string" &&
    typeof d.token?.assetName === "string" &&
    typeof d.merchant?.keyHash === "string" &&
    typeof d.merchant?.address === "string" &&
    typeof d.merchant?.settingsSeed?.txHash === "string" &&
    Array.isArray(d.plans) &&
    d.plans.every((p) => typeof p.id === "string" && /^\d+$/.test(p.price) && Number.isSafeInteger(p.interval));
  if (!ok) throw new AllowanceError("INVALID_INPUT", "Not a valid Allowance deployment file");
  return d;
}
