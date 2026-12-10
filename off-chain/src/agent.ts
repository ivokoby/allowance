// An AI agent with a budget. Its owner opens an Allowance subscription to an
// API provider ("agent" plan: at most 50 tUSD a week). The agent works through
// tasks; after each one the provider bills the usage with a real charge. When a
// task costs more than what is left this week, the provider's charge is refused:
// first by the SDK, then, built anyway, by the chain itself.
//
// The provider is the deployment's merchant (the CLI wallet). The agent's
// owner is a throwaway wallet whose mnemonic stays in a gitignored local file.

import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { type BuiltTx, MeshWallet, output } from "@meshsdk/core";

import {
  AllowanceError,
  awaitSubscription,
  availableNow,
  buildTx,
  cancel,
  chainTime,
  chargeUsage,
  loadSubscription,
  mintTestTokens,
  type Plan,
  subscribe,
  tryCharge,
  type TxContext,
  unitOf,
} from "./allowance/index.js";
import { type Deployment, planOf } from "./deployment.js";
import type { contextFromEnv } from "./node.js";
import { mnemonicWallet } from "./node.js";

type Ctx = Awaited<ReturnType<typeof contextFromEnv>>;

/** What the agent does, and what the provider bills for it (tUSD). */
const TASKS: { say: string; cost: number }[] = [
  { say: "Search 40 papers on solid-state batteries", cost: 12 },
  { say: "Read and summarise the 12 most cited", cost: 18 },
  { say: "Draft a 3-page market report", cost: 15 },
  { say: "Translate the report into 5 languages", cost: 10 },
];

const TUSD = 1_000_000n;
const fmt = (u: bigint) => `${Number(u) / 1e6} tUSD`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface AgentDemoIo {
  deployment: Deployment;
  save: () => void;
  networkName: string;
  send: (built: BuiltTx, address?: string) => Promise<string>;
}

export async function agentDemo(ctx: Ctx, io: AgentDemoIo, args: string[]) {
  const { deployment } = io;
  const plan: Plan = planOf(deployment, "agent");
  const tx = (deployment.transactions ??= {});
  const subs = (deployment.subscriptions ??= {});

  // The agent's owner.
  const secret = `.demo-agent-owner.${io.networkName}.local`;
  let words: string[];
  if (existsSync(secret)) words = readFileSync(secret, "utf-8").trim().split(/\s+/);
  else {
    const brewed = MeshWallet.brew();
    words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    writeFileSync(secret, `${words.join(" ")}\n`, { mode: 0o600 });
  }
  const ownerWallet = await mnemonicWallet(words, ctx.networkId, ctx.provider);
  const ownerAddress = await ownerWallet.getChangeAddress();
  const owner: TxContext = { builder: ctx.builder, payer: ownerWallet };

  console.log(`\n🤖  Agent budget demo · provider "${deployment.merchant.name}" · plan: ${fmt(plan.price)} per week\n`);

  // A fresh budget for each run with --fresh: close the old one first.
  if (args.includes("--fresh") && subs.agent) {
    console.log("Owner closes the previous budget and gets everything back …");
    try {
      tx.agentCancel = await io.send((await cancel(owner, plan, subs.agent)).built, ownerAddress);
    } catch (e) {
      if (!(e instanceof AllowanceError && e.code === "WALLET_NOT_FOUND")) throw e;
    }
    delete subs.agent;
    io.save();
  }

  if (!subs.agent) {
    const utxos = await ctx.provider.fetchAddressUTxOs(ownerAddress);
    const lovelace = utxos.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0), 0n);
    if (lovelace < 20_000_000n) {
      console.log("Funding the agent's owner (30 ADA) …");
      await io.send(await buildTx(ctx, "fund the agent owner", [output({ address: ownerAddress, value: { lovelace: 30_000_000n } })]), ownerAddress);
    }
    const tusd = utxos.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === unitOf(plan.token))?.quantity ?? 0), 0n);
    if (tusd < 60n * TUSD) {
      console.log("Owner mints 60 test tUSD …");
      await io.send(await mintTestTokens(owner, 60n * TUSD), ownerAddress);
    }
    console.log(`Owner gives the agent a budget: deposits 60 tUSD, the provider may take at most ${fmt(plan.price)} a week …`);
    const s = await subscribe(owner, plan, 60n * TUSD);
    tx.agentSubscribe = await io.send(s.built, s.scripts.walletAddress);
    subs.agent = s.ref;
    io.save();
    await awaitSubscription(ctx.provider, plan, s.ref, ctx.networkId);
  }
  const ref = subs.agent;

  for (const [i, task] of TASKS.entries()) {
    const cost = BigInt(task.cost) * TUSD;
    const view = await loadSubscription(ctx.provider, plan, ref, ctx.networkId);
    const left = availableNow(ref.anchor, plan.interval, plan.price, view.state, await chainTime(ctx.provider));
    console.log(`\n[task ${i + 1}] ${task.say}`);
    console.log(`         provider bills ${fmt(cost)} · budget left this week: ${fmt(left)}`);
    try {
      const billed = await chargeUsage(ctx, plan, ref, cost);
      tx[`agentCharge${i + 1}`] = await io.send(billed.built, billed.view.scripts.walletAddress);
      io.save();
      console.log(`         ✓ paid · ${fmt(billed.left)} left`);
      await sleep(5_000); // let the indexer catch up before the next read
    } catch (e) {
      if (!(e instanceof AllowanceError && e.code === "OVER_LIMIT")) throw e;
      console.log(`         ✗ SDK: ${e.message.replace(/\d+ units/, fmt(left))}`);
      console.log(`         The provider builds the charge anyway, to let the chain decide …`);
      try {
        await tryCharge(ctx, plan, ref, cost);
        console.log("         !! the chain accepted it: this should never happen");
      } catch (e2) {
        const why = e2 instanceof Error ? e2.message : String(e2);
        const evaluation = /script evaluation failed/.test(why) ? " (token_period_limit failed during script evaluation)" : "";
        console.log(`         ✗ chain: ${why.split(/\. |\n/)[0]}${evaluation}`);
      }
      const nextWeek = new Date(view.state.period || ref.anchor + plan.interval).toISOString().slice(0, 16).replace("T", " ");
      console.log(`\n🛑  Budget used up. The agent pauses until ${nextWeek} UTC; the owner can still cancel and get the rest back.`);
      break;
    }
  }
}
