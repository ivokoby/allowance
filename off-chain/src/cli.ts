// Command line for the merchant side of Allowance (and a test subscriber).
// Run through the Justfile: `just -f off-chain/Justfile <command>`.
//
// The chain is the local devnet when ../.env has INDEXER_URL, else Demeter
// (DEMETER_API_KEY in .env.local). The signing wallet is MNEMONIC in
// .env.local. The public data of a network's setup lives in
// ../deployments/<network>.json.

import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { type BuiltTx, MeshWallet, output } from "@meshsdk/core";

import {
  AllowanceError,
  awaitSubscription,
  awaitTx,
  buildTx,
  cancel,
  chainTime,
  charge,
  chargeStatus,
  deriveMerchant,
  deriveSubscription,
  directoryAddress,
  type MerchantProfile,
  profileUnit,
  publishProfile,
  hasBundledBlueprint,
  launchMerchant,
  listNotices,
  type MerchantRef,
  mintTestTokens,
  type Plan,
  type SubscriptionRef,
  subscribe,
  TEST_TOKEN_DECIMALS,
  testToken,
  topUp,
  type TxContext,
  unitOf,
  verifySubscription,
} from "./allowance/index.js";
import { runCollector } from "./collector.js";
import { type Deployment, type DeploymentPlan, planOf, plansOf } from "./deployment.js";
import {
  type AllowanceEnv,
  contextFromEnv,
  deploymentPath,
  loadDeployment,
  loadEnv,
  mnemonicWallet,
  saveDeployment,
  topupOnDevnet,
} from "./node.js";

const MIN = 60_000;
const DAY = 86_400_000;

/** The demo merchant's plans: one short enough to watch live, two realistic ones. */
export const DEMO_PLANS: DeploymentPlan[] = [
  {
    id: "live",
    title: "Live demo · every 5 minutes",
    description: "A short period so a whole billing cycle fits in a demo.",
    price: "1000000",
    interval: 5 * MIN,
    suggestedPeriods: 5,
  },
  {
    id: "pro",
    title: "Pro plan",
    description: "A design tool subscription, billed every 30 days.",
    price: "10000000",
    interval: 30 * DAY,
    suggestedPeriods: 3,
  },
  {
    id: "agent",
    title: "AI agent budget",
    description: "An AI agent may spend up to this much per week, and only with this provider.",
    price: "50000000",
    interval: 7 * DAY,
    suggestedPeriods: 2,
  },
];

// ------------------------------------------------------------------ helpers

function fail(message: string): never {
  console.error(`✗ ${message}`);
  process.exit(1);
}

function requireEnv(): AllowanceEnv {
  const result = loadEnv();
  if (!result.ok) {
    fail(
      `Missing configuration: ${result.missing.join(", ")}.\n` +
        "  Copy off-chain/.env.example to off-chain/.env.local and fill it in, or start a devnet (just -f devnet/Justfile dev).",
    );
  }
  if (!hasBundledBlueprint()) fail("No blueprint bundled. Run `just build` from the project root first.");
  return result.env;
}

function requireDeployment(env: AllowanceEnv): Deployment {
  const deployment = loadDeployment(env.deploymentName);
  if (!deployment) {
    fail(`No deployment at ${deploymentPath(env.deploymentName)}. Run \`just -f off-chain/Justfile deploy\` first.`);
  }
  return deployment;
}

/** "12.5" tUSD → units. */
function parseAmount(text: string | undefined, decimals = TEST_TOKEN_DECIMALS): bigint {
  if (!text || !/^\d+(\.\d+)?$/.test(text)) fail(`"${text ?? ""}" is not an amount (e.g. 10 or 2.5)`);
  const [whole, frac = ""] = text.split(".");
  if (frac.length > decimals) fail(`at most ${decimals} decimals`);
  return BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}

function formatAmount(units: bigint, decimals = TEST_TOKEN_DECIMALS, symbol = "tUSD"): string {
  const base = 10n ** BigInt(decimals);
  const frac = (units % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${units / base}${frac ? `.${frac}` : ""} ${symbol}`;
}

const ms = (n: number) => (n % DAY === 0 ? `${n / DAY} day(s)` : n % MIN === 0 ? `${n / MIN} min` : `${n} ms`);

async function send(built: BuiltTx, fetcher: Parameters<typeof awaitTx>[0], address?: string): Promise<string> {
  await built.sign();
  await built.submit();
  console.log(`  submitted ${built.txHash}, waiting for confirmation …`);
  await awaitTx(fetcher, built.txHash, { address });
  console.log(`  ✓ confirmed (fee ${formatAmount(built.fee, 6, "ADA")})`);
  return built.txHash;
}

/** Find a subscription by its seed (`txHash#index`, or a unique prefix of the hash). */
async function findRef(
  fetcher: Parameters<typeof listNotices>[0],
  deployment: Deployment,
  networkId: number,
  query: string | undefined,
): Promise<{ ref: SubscriptionRef; plan: Plan }> {
  if (!query) fail("Give the subscription's seed (txHash#index, or the start of the hash). See `status`.");
  const notices = await listNotices(fetcher, deployment.merchant, networkId);
  const matches = notices.filter((n) => `${n.ref.seed.txHash}#${n.ref.seed.outputIndex}`.startsWith(query));
  if (matches.length !== 1) fail(matches.length === 0 ? `No subscription matches "${query}"` : `"${query}" matches several subscriptions`);
  const { ref } = matches[0]!;
  return { ref, plan: planOf(deployment, ref.planId) };
}

/** On a local devnet a subscription must expire within the 5-minute time horizon. */
const subscribeTtl = (env: AllowanceEnv) => (env.deploymentName === "devnet" ? 120_000 : undefined);

// ----------------------------------------------------------------- commands

async function status() {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  const address = await ctx.wallet.getChangeAddress();
  const utxos = await ctx.provider.fetchAddressUTxOs(address);
  const lovelace = utxos.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0), 0n);
  const tusd = utxos.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === unitOf(testToken()))?.quantity ?? 0), 0n);
  console.log(`Network: ${env.deploymentName} (${env.provider.kind === "yaci" ? "local devnet" : "Demeter"})`);
  console.log(`Wallet:  ${address}\n         ${formatAmount(lovelace, 6, "ADA")}, ${formatAmount(tusd)}`);

  const deployment = loadDeployment(env.deploymentName);
  if (!deployment) {
    console.log(`\nNo deployment yet (${deploymentPath(env.deploymentName)}). Run \`deploy\` or \`merchant-init\`.`);
    return;
  }
  const derived = deriveMerchant(deployment.merchant, ctx.networkId);
  console.log(`\nMerchant "${deployment.merchant.name}"`);
  console.log(`  payout address   ${deployment.merchant.address}`);
  console.log(`  settings policy  ${derived.settingsPolicy}`);
  console.log(`  notice address   ${derived.noticeAddress}`);
  console.log(`\nPlans:`);
  for (const p of deployment.plans) console.log(`  ${p.id.padEnd(8)} ${formatAmount(BigInt(p.price))} every ${ms(p.interval)}  ${p.title}`);

  const plans = plansOf(deployment);
  const now = await chainTime(ctx.provider);
  const notices = await listNotices(ctx.provider, deployment.merchant, ctx.networkId);
  console.log(`\nSubscriptions (${notices.length} notice(s)):`);
  for (const { ref } of notices) {
    const plan = plans.find((p) => p.id === ref.planId);
    const id = `${ref.seed.txHash.slice(0, 10)}…#${ref.seed.outputIndex}`;
    if (!plan) {
      console.log(`  ${id}  unknown plan "${ref.planId}"`);
      continue;
    }
    const result = await verifySubscription(ctx.provider, plan, ref, ctx.networkId);
    if (!result.ok) {
      console.log(`  ${id}  ${ref.planId.padEnd(6)} ${result.code === "WALLET_NOT_FOUND" ? "cancelled" : `NOT VALID: ${result.reason}`}`);
      continue;
    }
    const s = chargeStatus(result.view, now);
    const when = s.due ? "due now" : `${s.reason.toLowerCase().replace(/_/g, " ")}, next ${new Date(s.nextAt).toISOString()}`;
    console.log(`  ${id}  ${ref.planId.padEnd(6)} balance ${formatAmount(result.view.balance).padEnd(12)} ${when}`);
  }
}

async function tokenMint(args: string[]) {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  const amount = parseAmount(args[0] ?? "100");
  const to = args[1];
  console.log(`Minting ${formatAmount(amount)} (policy ${testToken().policyId}) …`);
  await send(await mintTestTokens(ctx, amount, to), ctx.provider);
}

/** The directory profile of a merchant and its deployment plans. */
function profileOf(name: string, merchant: MerchantRef, plans: DeploymentPlan[], publishedAt: number): MerchantProfile {
  return {
    name,
    merchant: { keyHash: merchant.keyHash, address: merchant.address, settingsSeed: merchant.settingsSeed },
    token: testToken(),
    plans: plans.map((p) => ({
      id: p.id,
      title: p.title,
      description: p.description ?? "",
      price: BigInt(p.price),
      interval: p.interval,
      suggestedPeriods: p.suggestedPeriods ?? 1,
    })),
    publishedAt,
  };
}

/** Publish the deployment merchant's plans in the on-chain directory. */
async function publish() {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  const deployment = loadDeployment(env.deploymentName);
  if (!deployment) fail("No deployment yet: run `deploy` or `merchant-init` first.");
  const profile = profileOf(
    deployment.merchant.name,
    deployment.merchant,
    deployment.plans,
    await chainTime(ctx.provider),
  );
  console.log(`Publishing "${profile.name}" with ${profile.plans.length} plan(s) at ${directoryAddress(ctx.networkId)} …`);
  const txHash = await send(await publishProfile(ctx, profile), ctx.provider, directoryAddress(ctx.networkId));
  (deployment.transactions ??= {}).publishProfile = txHash;
  deployment.scripts = { ...deployment.scripts, directoryAddress: directoryAddress(ctx.networkId), profilePolicy: profileUnit(profile.merchant.keyHash).slice(0, 56) };
  console.log(`Saved ${saveDeployment(env.deploymentName, deployment)}`);
}

async function merchantInit(args: string[]) {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  await ensureMerchant(env, ctx, args.join(" ") || "Northwind Studio");
}

/** Launch the merchant (if the deployment has none) and save the deployment. */
async function ensureMerchant(
  env: AllowanceEnv,
  ctx: Awaited<ReturnType<typeof contextFromEnv>>,
  name: string,
): Promise<Deployment> {
  const existing = loadDeployment(env.deploymentName);
  if (existing) {
    console.log(`Merchant "${existing.merchant.name}" already set up in ${deploymentPath(env.deploymentName)}.`);
    return existing;
  }
  await topupOnDevnet(ctx.provider, await ctx.wallet.getChangeAddress(), "1000");
  console.log(`Launching the merchant's Settings (only this wallet's key may charge) and publishing its plans …`);
  const { merchant: _, ...draft } = profileOf(name, { keyHash: "", address: "", settingsSeed: { txHash: "", outputIndex: 0 } }, DEMO_PLANS, await chainTime(ctx.provider));
  const { built, merchant } = await launchMerchant(ctx, { profile: draft });
  const txHash = await send(built, ctx.provider, merchant.address);
  const derived = deriveMerchant(merchant, ctx.networkId);
  const token = testToken();
  const deployment: Deployment = {
    network: env.deploymentName,
    token: { ...token, symbol: "tUSD", decimals: TEST_TOKEN_DECIMALS },
    merchant: {
      name,
      ...merchant,
      settingsPolicy: derived.settingsPolicy,
      settingsAddress: derived.settingsAddress,
      noticeAddress: derived.noticeAddress,
    },
    plans: DEMO_PLANS,
    scripts: {
      tusdPolicy: token.policyId,
      settingsPolicy: derived.settingsPolicy,
      tokenPeriodLimitUnparameterised: blueprintHash(),
      directoryAddress: directoryAddress(ctx.networkId),
    },
    transactions: { merchantSettingsLaunch: txHash, publishProfile: txHash },
  };
  console.log(`Saved ${saveDeployment(env.deploymentName, deployment)}`);
  return deployment;
}

function blueprintHash(): string {
  const path = "../blueprint/plutus.json";
  if (!existsSync(path)) return "";
  const blueprint = JSON.parse(readFileSync(path, "utf-8")) as { validators: Array<{ title: string; hash: string }> };
  return blueprint.validators.find((v) => v.title.startsWith("token_period_limit."))?.hash ?? "";
}

async function subscribeCmd(args: string[]) {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const ctx = await contextFromEnv(env);
  const plan = planOf(deployment, args[0] ?? fail("Usage: subscribe <plan> <deposit>"));
  const deposit = parseAmount(args[1]);
  console.log(`Subscribing to "${plan.id}" with ${formatAmount(deposit)} …`);
  const result = await subscribe(ctx, plan, deposit, { ttlMs: subscribeTtl(env) });
  await send(result.built, ctx.provider, result.scripts.walletAddress);
  console.log(`  wallet ${result.scripts.walletAddress}\n  id     ${result.ref.seed.txHash}#${result.ref.seed.outputIndex}`);
}

async function chargeCmd(args: string[]) {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const ctx = await contextFromEnv(env);
  if (args[0] === "all" || args[0] === undefined) {
    const { collectOnce } = await import("./collector.js");
    const result = await collectOnce({ ctx, fetcher: ctx.provider, networkId: ctx.networkId, plans: plansOf(deployment) });
    console.log(`${result.charged} charged, ${result.checked} checked.`);
    return;
  }
  const { ref, plan } = await findRef(ctx.provider, deployment, ctx.networkId, args[0]);
  const result = await charge(ctx, plan, ref);
  console.log(`Charging ${formatAmount(result.amount)} …`);
  await send(result.built, ctx.provider, result.view.scripts.walletAddress);
}

async function topupCmd(args: string[]) {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const ctx = await contextFromEnv(env);
  const { ref, plan } = await findRef(ctx.provider, deployment, ctx.networkId, args[0]);
  const amount = parseAmount(args[1]);
  console.log(`Topping up ${formatAmount(amount)} …`);
  await send(await topUp(ctx, plan, ref, amount), ctx.provider, deriveSubscription(plan, ref, ctx.networkId).walletAddress);
}

async function cancelCmd(args: string[]) {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const ctx = await contextFromEnv(env);
  const { ref, plan } = await findRef(ctx.provider, deployment, ctx.networkId, args[0]);
  const result = await cancel(ctx, plan, ref);
  console.log(`Cancelling: ${formatAmount(result.tokens)} and ${formatAmount(result.lovelace, 6, "ADA")} (+ rule deposits) return to the subscriber …`);
  await send(result.built, ctx.provider);
}

async function collector() {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const ctx = await contextFromEnv(env);
  const pollMs = Number(process.env.COLLECTOR_POLL_MS ?? "") || 20_000;
  await runCollector({
    ctx,
    fetcher: ctx.provider,
    networkId: ctx.networkId,
    plans: plansOf(deployment),
    statePath: `collector-state.${env.deploymentName}.json`,
    pollMs,
  });
}

/**
 * Reproducible setup of a network: the merchant and its plans, then a demo
 * subscriber (a throwaway wallet, funded by the merchant) that subscribes to
 * "live" and is charged once, and subscribes to "pro" and cancels. Every
 * transaction is recorded in the deployment file. Safe to re-run: the merchant
 * is launched once, the demo runs again only with `--demo`.
 */
async function deploy(args: string[]) {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  let deployment = await ensureMerchant(env, ctx, "Northwind Studio");
  const fresh = args.includes("--demo");
  if (deployment.transactions?.cancelPro && !fresh) {
    console.log("The demo subscriptions already exist. Re-run with --demo to create new ones.");
    return;
  }
  const plans = plansOf(deployment);
  const tx = (deployment.transactions ??= {});
  const subs = (deployment.subscriptions ??= {});
  if (fresh) {
    for (const key of ["fundDemoSubscriber", "mintTestTokens", "subscribeLive", "chargeLive", "subscribePro", "cancelPro"]) delete tx[key];
    delete subs.live;
    delete subs.proCancelled;
  }
  const save = () => saveDeployment(env.deploymentName, deployment);

  // A throwaway demo subscriber. Its mnemonic stays in a gitignored local file.
  const secretPath = `.demo-subscriber.${env.deploymentName}.local`;
  let words: string[];
  if (existsSync(secretPath)) words = readFileSync(secretPath, "utf-8").trim().split(/\s+/);
  else {
    const brewed = MeshWallet.brew();
    words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    writeFileSync(secretPath, `${words.join(" ")}\n`, { mode: 0o600 });
  }
  const subscriberWallet = await mnemonicWallet(words, env.networkId, ctx.provider);
  const subscriberAddress = await subscriberWallet.getChangeAddress();
  const subscriber: TxContext = { builder: ctx.builder, payer: subscriberWallet };
  console.log(`Demo subscriber: ${subscriberAddress}`);

  // Fund it: 40 ADA from the merchant, then 100 tUSD minted by itself.
  // Every step is recorded as it lands, so a re-run resumes where one stopped.
  if (!tx.fundDemoSubscriber && !(await topupOnDevnet(ctx.provider, subscriberAddress, "40"))) {
    console.log("Funding the demo subscriber (40 ADA) …");
    tx.fundDemoSubscriber = await send(
      await buildTx(ctx, "fund the demo subscriber", [output({ address: subscriberAddress, value: { lovelace: 40_000_000n } })]),
      ctx.provider,
      subscriberAddress,
    );
    save();
  }
  if (!tx.mintTestTokens) {
    console.log("Minting 100 tUSD for the demo subscriber …");
    tx.mintTestTokens = await send(await mintTestTokens(subscriber, 100_000_000n), ctx.provider, subscriberAddress);
    save();
  }

  // Subscription 1: "live", charged once.
  const live = plans.find((p) => p.id === "live")!;
  if (!subs.live) {
    console.log(`Subscribing to "live" with 5 tUSD …`);
    const first = await subscribe(subscriber, live, 5_000_000n, { ttlMs: subscribeTtl(env) });
    tx.subscribeLive = await send(first.built, ctx.provider, first.scripts.walletAddress);
    subs.live = first.ref;
    save();
  }
  const first = { ref: subs.live };
  if (!tx.chargeLive) {
    await awaitSubscription(ctx.provider, live, first.ref, ctx.networkId);
    console.log("Charging it (merchant) …");
    const charged = await charge(ctx, live, first.ref);
    tx.chargeLive = await send(charged.built, ctx.provider, deriveSubscription(live, first.ref, ctx.networkId).walletAddress);
    save();
  }

  // Subscription 2: "pro", then cancelled by the subscriber.
  const pro = plans.find((p) => p.id === "pro")!;
  if (!subs.proCancelled) {
    console.log(`Subscribing to "pro" with 10 tUSD …`);
    const second = await subscribe(subscriber, pro, 10_000_000n, { ttlMs: subscribeTtl(env) });
    tx.subscribePro = await send(second.built, ctx.provider, second.scripts.walletAddress);
    subs.proCancelled = second.ref;
    save();
  }
  if (!tx.cancelPro) {
    await awaitSubscription(ctx.provider, pro, subs.proCancelled, ctx.networkId);
    console.log("Cancelling it (subscriber) …");
    tx.cancelPro = await send((await cancel(subscriber, pro, subs.proCancelled)).built, ctx.provider, subscriberAddress);
    save();
  }

  const derived = deriveSubscription(live, first.ref, ctx.networkId);
  deployment = { ...deployment, scripts: { ...deployment.scripts, demoLiveWallet: derived.walletAddress, demoLiveWalletPolicy: derived.walletHash, demoLiveTokenPeriodLimit: derived.limitHash } };
  console.log(`Saved ${saveDeployment(env.deploymentName, deployment)}`);
}

async function agentDemoCmd(args: string[]) {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const ctx = await contextFromEnv(env);
  const { agentDemo } = await import("./agent.js");
  await agentDemo(ctx, {
    deployment,
    networkName: env.deploymentName,
    save: () => saveDeployment(env.deploymentName, deployment),
    send: (built, address) => send(built, ctx.provider, address),
  }, args);
}

// ---------------------------------------------------------------- dispatch

const COMMANDS: Record<string, (args: string[]) => Promise<void>> = {
  status,
  "token-mint": tokenMint,
  "merchant-init": merchantInit,
  publish,
  "agent-demo": agentDemoCmd,
  subscribe: subscribeCmd,
  charge: chargeCmd,
  topup: topupCmd,
  cancel: cancelCmd,
  collector,
  deploy,
};

const [command = "status", ...rest] = process.argv.slice(2);
const run = COMMANDS[command];
if (!run) fail(`Unknown command "${command}". Commands: ${Object.keys(COMMANDS).join(", ")}`);
run(rest)
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    if (error instanceof AllowanceError) fail(`${error.code}: ${error.message}`);
    console.error(error);
    process.exit(1);
  });
