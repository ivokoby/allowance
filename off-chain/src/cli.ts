// Command line for Allowance: the merchant's side (setup, charging keys,
// collector) and a subscriber's side (account, subscriptions).
// Run through the Justfile: `just -f off-chain/Justfile <command>`.
//
// The chain is the local devnet when ../.env has INDEXER_URL, else Demeter
// (DEMETER_API_KEY in .env.local). The signing wallet is MNEMONIC in
// .env.local: the merchant's admin wallet for merchant commands, a
// subscriber's wallet for account commands. The collector signs with its own
// key (COLLECTOR_MNEMONIC, or the local file `deploy` creates). The public data
// of a network's setup lives in ../deployments/<network>.json.

import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { type BuiltTx, type MeshWallet, MeshWallet as Wallet, output } from "@meshsdk/core";

import {
  accountKey,
  type AccountView,
  addAllowances,
  AllowanceError,
  applyChargeKeys,
  availableNow,
  awaitAccount,
  awaitChainTime,
  awaitTx,
  balanceOf,
  buildTx,
  chainTime,
  charge,
  chargeStatus,
  closeAccount,
  deposit,
  deriveMerchant,
  directoryAddress,
  findAccounts,
  hasBundledBlueprint,
  launchMerchant,
  listReceipts,
  type MerchantProfile,
  type MerchantRef,
  merchantSubscriptions,
  mintTestTokens,
  paymentKeyHash,
  planAllowance,
  planSubscriptions,
  profileUnit,
  protocolOf,
  proposeChargeKeys,
  publishProfile,
  quantityOf,
  readChargeKeys,
  subscribe,
  sweepReceipts,
  TEST_TOKEN_DECIMALS,
  testToken,
  type TxContext,
  unitOf,
  unsubscribe,
  withdraw,
} from "./allowance/index.js";
import { type CollectorRecord, runCollector, servedPlans } from "./collector.js";
import { ensureProtocol } from "./setup.js";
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
    id: "team",
    title: "Team plan",
    description: "Five seats, billed every 30 days.",
    price: "40000000",
    interval: 30 * DAY,
    suggestedPeriods: 2,
  },
];

// ------------------------------------------------------------------ helpers

type Ctx = Awaited<ReturnType<typeof contextFromEnv>>;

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

export function formatAmount(units: bigint, decimals = TEST_TOKEN_DECIMALS, symbol = "tUSD"): string {
  const base = 10n ** BigInt(decimals);
  const frac = (units % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${units / base}${frac ? `.${frac}` : ""} ${symbol}`;
}

const ada = (lovelace: bigint) => formatAmount(lovelace, 6, "ADA");
const ms = (n: number) => (n % DAY === 0 ? `${n / DAY} day(s)` : n % MIN === 0 ? `${n / MIN} min` : `${n} ms`);
const short = (hash: string) => `${hash.slice(0, 10)}…`;
const tusdIn = (view: AccountView) => balanceOf(view, testToken());

async function send(built: BuiltTx, ctx: Ctx, address?: string, signers?: MeshWallet[]): Promise<string> {
  await (signers ? built.sign({ signers }) : built.sign());
  await built.submit();
  console.log(`  submitted ${built.txHash}, waiting for confirmation …`);
  await awaitTx(ctx.provider, built.txHash, { address });
  console.log(`  ✓ confirmed (fee ${ada(built.fee)})`);
  return built.txHash;
}

/** A throwaway wallet whose mnemonic stays in a gitignored local file (created on first use). */
async function localWallet(ctx: Ctx, path: string): Promise<{ wallet: MeshWallet; address: string; keyHash: string; ctx: Ctx }> {
  let words: string[];
  if (existsSync(path)) words = readFileSync(path, "utf-8").trim().split(/\s+/);
  else {
    const brewed = Wallet.brew();
    words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    writeFileSync(path, `${words.join(" ")}\n`, { mode: 0o600 });
  }
  const wallet = await mnemonicWallet(words, ctx.networkId, ctx.provider);
  const address = await wallet.getChangeAddress();
  return { wallet, address, keyHash: paymentKeyHash(address), ctx: { ...ctx, payer: wallet, wallet } };
}

/** The collector's wallet: COLLECTOR_MNEMONIC, else the local file `deploy` created. */
async function collectorWallet(env: AllowanceEnv, ctx: Ctx) {
  const words = (process.env.COLLECTOR_MNEMONIC ?? "").trim();
  if (words) {
    const wallet = await mnemonicWallet(words.split(/\s+/), ctx.networkId, ctx.provider);
    const address = await wallet.getChangeAddress();
    return { wallet, address, keyHash: paymentKeyHash(address), ctx: { ...ctx, payer: wallet, wallet } };
  }
  return localWallet(ctx, `.collector.${env.deploymentName}.local`);
}

async function balances(ctx: Ctx, address: string): Promise<{ lovelace: bigint; tusd: bigint }> {
  const utxos = (await ctx.provider.fetchAddressUTxOs(address)).filter((u) => !u.output.plutusData);
  return {
    lovelace: utxos.reduce((s, u) => s + quantityOf(u, "lovelace"), 0n),
    tusd: utxos.reduce((s, u) => s + quantityOf(u, unitOf(testToken())), 0n),
  };
}

/** Send ADA from the payer to `address` until it holds at least `min`. */
async function fundTo(ctx: Ctx, address: string, min: bigint, amount: bigint, what: string): Promise<string | undefined> {
  if ((await balances(ctx, address)).lovelace >= min) return undefined;
  if (await topupOnDevnet(ctx.provider, address, String(amount / 1_000_000n))) {
    for (let i = 0; i < 60 && (await balances(ctx, address)).lovelace < min; i++) await new Promise((r) => setTimeout(r, 1000));
    return undefined;
  }
  console.log(`Funding ${what} (${ada(amount)}) …`);
  return send(await buildTx(ctx, `fund ${what}`, [output({ address, value: { lovelace: amount } })]), ctx, address);
}

/** On a local devnet a transaction must expire within the 5-minute time horizon. */
const grantTtl = (env: AllowanceEnv) => (env.deploymentName === "devnet" ? { ttlMs: 120_000 } : {});

/** The payer's account (its first one), or fail. */
async function myAccount(ctx: Ctx): Promise<AccountView> {
  const accounts = await findAccounts(ctx.provider, paymentKeyHash(await ctx.wallet.getChangeAddress()), ctx.networkId);
  if (!accounts[0]) fail("This wallet has no Allowance account. `subscribe <plan> <deposit>` opens one.");
  return accounts[0];
}

function describeRow(view: AccountView, index: number, now: number, deployment: Deployment | null): string {
  const row = view.allowances[index]!;
  const who =
    row.spender.kind === "key"
      ? `key ${short(row.spender.hash)}`
      : row.spender.settingsPolicy === deployment?.merchant.settingsPolicy
        ? deployment.merchant.name
        : `merchant ${short(row.spender.settingsPolicy)}`;
  const left = now < row.anchor ? row.maxSpend : availableNow(row.anchor, row.interval, row.maxSpend, row, now);
  return `${row.label.padEnd(16)} ${formatAmount(row.maxSpend).padEnd(10)} every ${ms(row.interval).padEnd(9)} ${who.padEnd(20)} left now ${formatAmount(left)}`;
}

// ----------------------------------------------------------------- commands

async function status() {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  const address = await ctx.wallet.getChangeAddress();
  const mine = await balances(ctx, address);
  console.log(`Network: ${env.deploymentName} (${env.provider.kind === "yaci" ? "local devnet" : "Demeter"})`);
  console.log(`Wallet:  ${address}\n         ${ada(mine.lovelace)}, ${formatAmount(mine.tusd)}`);
  const now = await chainTime(ctx.provider);

  const deployment = loadDeployment(env.deploymentName);
  const accounts = await findAccounts(ctx.provider, paymentKeyHash(address), ctx.networkId);
  for (const account of accounts) {
    console.log(`\nAccount ${accountKey(account.ref)}`);
    console.log(`  balance ${formatAmount(tusdIn(account))} · ${ada(account.lovelace)} · ${account.allowances.length} allowance(s)`);
    account.allowances.forEach((_, i) => console.log(`  ${i}  ${describeRow(account, i, now, deployment)}`));
  }

  const protocol = protocolOf(ctx.networkId);
  console.log(`\nProtocol`);
  console.log(`  account address  ${protocol.accountAddress}`);
  console.log(`  account policy   ${protocol.accountHash}`);
  console.log(`  allowances rule  ${protocol.rulesHash}`);

  if (!deployment) {
    console.log(`\nNo deployment yet (${deploymentPath(env.deploymentName)}). Run \`deploy\` or \`merchant-init\`.`);
    return;
  }
  const derived = deriveMerchant(deployment.merchant, ctx.networkId);
  const keys = await readChargeKeys(ctx, deployment.merchant);
  console.log(`\nMerchant "${deployment.merchant.name}"`);
  console.log(`  admin key        ${deployment.merchant.keyHash}`);
  console.log(`  payout address   ${deployment.merchant.address}`);
  console.log(`  settings policy  ${derived.settingsPolicy}`);
  console.log(`  charging keys    ${keys.members.join(", ")}`);
  if (keys.pending) console.log(`  proposed keys    ${keys.pending.members.join(", ")} (from ${new Date(keys.pending.applyAt).toISOString()})`);
  const unswept = await listReceipts(ctx.provider, deployment.merchant.address);
  if (unswept.length > 0) console.log(`  payments to gather: ${unswept.length} (\`sweep\`, from the payout wallet)`);
  console.log(`\nPlans:`);
  for (const p of deployment.plans) console.log(`  ${p.id.padEnd(8)} ${formatAmount(BigInt(p.price))} every ${ms(p.interval)}  ${p.title}`);

  const found = await merchantSubscriptions(ctx.provider, plansOf(deployment), ctx.networkId);
  console.log(`\nSubscriptions (${found.subscriptions.length} in ${found.accounts.length} account(s)):`);
  for (const s of found.subscriptions) {
    const state = chargeStatus(s.row, tusdIn(s.account), now);
    const when = state.due ? "due now" : `${state.reason.toLowerCase().replace(/_/g, " ")}, next ${new Date(state.nextAt).toISOString()}`;
    console.log(`  ${short(accountKey(s.account.ref))}  ${s.plan.id.padEnd(6)} balance ${formatAmount(tusdIn(s.account)).padEnd(12)} ${when}`);
  }
}

async function tokenMint(args: string[]) {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  const amount = parseAmount(args[0] ?? "100");
  console.log(`Minting ${formatAmount(amount)} (policy ${testToken().policyId}) …`);
  await send(await mintTestTokens(ctx, amount, args[1] || undefined), ctx);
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
  const deployment = requireDeployment(env);
  const profile = profileOf(deployment.merchant.name, deployment.merchant, deployment.plans, await chainTime(ctx.provider));
  console.log(`Publishing "${profile.name}" with ${profile.plans.length} plan(s) at ${directoryAddress(ctx.networkId)} …`);
  const txHash = await send(await publishProfile(ctx, profile), ctx, directoryAddress(ctx.networkId));
  (deployment.transactions ??= {}).publishProfile = txHash;
  console.log(`Saved ${saveDeployment(env.deploymentName, deployment)}`);
}

async function merchantInit(args: string[]) {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  await ensureMerchant(env, ctx, args.join(" ") || "Northwind Studio");
}

function scriptsOf(deployment: Deployment, networkId: number): Record<string, string> {
  const derived = deriveMerchant(deployment.merchant, networkId);
  const protocol = protocolOf(networkId);
  const kept = Object.fromEntries(
    Object.entries(deployment.scripts ?? {}).filter(([key]) => key === "accountReference" || key === "allowancesReference"),
  );
  return {
    // The protocol: one account script and one rule for everyone.
    accountAddress: protocol.accountAddress,
    accountPolicy: protocol.accountHash,
    allowancesRule: protocol.rulesHash,
    referenceAddress: protocol.referenceAddress,
    ...kept,
    tusdPolicy: testToken().policyId,
    // This merchant.
    settingsPolicy: derived.settingsPolicy,
    directoryAddress: directoryAddress(networkId),
    profilePolicy: profileUnit(deployment.merchant.keyHash).slice(0, 56),
  };
}

/**
 * Once per network: store the two shared scripts on chain and register the
 * rule. What it did is recorded in the deployment file.
 */
async function ensureProtocolFor(env: AllowanceEnv, ctx: Ctx, deployment: Deployment): Promise<void> {
  const tx = (deployment.transactions ??= {});
  const setup = await ensureProtocol(ctx, {
    log: (line) => console.log(`  ${line}`),
    registered: tx.registerAllowancesRule !== undefined,
  });
  const names: Record<string, string> = {
    "reference script (account)": "accountReferenceScript",
    "reference script (rules)": "allowancesReferenceScript",
    "register the rule": "registerAllowancesRule",
  };
  for (const [step, hash] of Object.entries(setup.transactions)) tx[names[step] ?? step] = hash;
  // Registered by someone else before: nothing of ours to record, but remember it is done.
  tx.registerAllowancesRule ??= "already registered";
  const outRef = (u?: { input: { txHash: string; outputIndex: number } }) => (u ? `${u.input.txHash}#${u.input.outputIndex}` : "");
  deployment.scripts = {
    ...scriptsOf(deployment, ctx.networkId),
    accountReference: outRef(setup.references.account),
    allowancesReference: outRef(setup.references.rules),
  };
  saveDeployment(env.deploymentName, deployment);
}

async function protocolInit() {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  const deployment = requireDeployment(env);
  console.log("Setting up the protocol (reference scripts and the rule's registration) …");
  await ensureProtocolFor(env, ctx, deployment);
  console.log(`Saved ${deploymentPath(env.deploymentName)}`);
}

/** Launch the merchant (if the deployment has none) and save the deployment. */
async function ensureMerchant(env: AllowanceEnv, ctx: Ctx, name: string): Promise<Deployment> {
  const existing = loadDeployment(env.deploymentName);
  if (existing) {
    console.log(`Merchant "${existing.merchant.name}" already set up in ${deploymentPath(env.deploymentName)}.`);
    return existing;
  }
  await topupOnDevnet(ctx.provider, await ctx.wallet.getChangeAddress(), "1000");
  console.log(`Launching the merchant's Settings (this wallet's key is its admin key) and publishing its plans …`);
  const { merchant: _, ...draft } = profileOf(name, { keyHash: "", address: "", settingsSeed: { txHash: "", outputIndex: 0 } }, DEMO_PLANS, await chainTime(ctx.provider));
  const { built, merchant } = await launchMerchant(ctx, { profile: draft });
  const txHash = await send(built, ctx, merchant.address);
  const derived = deriveMerchant(merchant, ctx.networkId);
  const deployment: Deployment = {
    network: env.deploymentName,
    token: { ...testToken(), symbol: "tUSD", decimals: TEST_TOKEN_DECIMALS },
    merchant: {
      name,
      ...merchant,
      settingsPolicy: derived.settingsPolicy,
      settingsAddress: derived.settingsAddress,
      chargeKeys: [merchant.keyHash],
    },
    plans: DEMO_PLANS,
    transactions: { merchantSettingsLaunch: txHash, publishProfile: txHash },
  };
  deployment.scripts = scriptsOf(deployment, ctx.networkId);
  console.log(`Saved ${saveDeployment(env.deploymentName, deployment)}`);
  return deployment;
}

/**
 * Replace the merchant's charging keys: propose, wait until the change can be
 * applied, apply. Signed by the admin key; no subscriber signs anything.
 */
async function setChargeKeys(env: AllowanceEnv, ctx: Ctx, deployment: Deployment, members: string[]): Promise<{ propose: string; apply: string }> {
  const { merchant } = deployment;
  let keys = await readChargeKeys(ctx, merchant);
  let propose = "";
  if (!keys.pending || keys.pending.members.join() !== members.join()) {
    console.log(`Proposing the charging keys ${members.map(short).join(", ")} …`);
    const proposal = await proposeChargeKeys(ctx, merchant, members, env.deploymentName === "devnet" ? { ttlMs: 20_000 } : {});
    propose = await send(proposal.built, ctx, deployment.merchant.settingsAddress);
    for (let i = 0; i < 60 && !(keys = await readChargeKeys(ctx, merchant)).pending; i++) await new Promise((r) => setTimeout(r, 3000));
  }
  if (!keys.pending) fail("The proposal did not show up on chain");
  console.log(`Waiting until the change can be applied (${new Date(keys.pending.applyAt).toISOString()}) …`);
  await awaitChainTime(ctx.provider, keys.pending.applyAt + 2_000);
  const apply = await send(await applyChargeKeys(ctx, merchant), ctx, deployment.merchant.settingsAddress);
  for (let i = 0; i < 60 && (await readChargeKeys(ctx, merchant)).members.join() !== members.join(); i++) await new Promise((r) => setTimeout(r, 3000));
  deployment.merchant.chargeKeys = members;
  saveDeployment(env.deploymentName, deployment);
  return { propose, apply };
}

/** `rotate-key <key hash …>`: set the merchant's charging keys (admin wallet). */
async function rotateKey(args: string[]) {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const ctx = await contextFromEnv(env);
  if (args.length === 0) fail("Usage: rotate-key <key hash> [<key hash> …]  (the keys allowed to charge from now on)");
  await setChargeKeys(env, ctx, deployment, args);
  console.log(`✓ Charging keys replaced. Every other key stopped working with that transaction.`);
}

async function subscribeCmd(args: string[]) {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const ctx = await contextFromEnv(env);
  const plan = planOf(deployment, args[0] ?? fail("Usage: subscribe <plan> [deposit]"));
  const amount = args[1] ? parseAmount(args[1]) : undefined;
  const result = await subscribe(ctx, plan, { deposit: amount, ...grantTtl(env) });
  const funds = amount ? ` and adding ${formatAmount(amount)}` : "";
  console.log(result.opened ? `Opening an account, subscribing to "${plan.id}"${funds} …` : `Adding "${plan.id}" to the account${funds} (one signature) …`);
  await send(result.built, ctx, protocolOf(ctx.networkId).accountAddress);
  console.log(`  account ${accountKey(result.ref)}`);
}

async function unsubscribeCmd(args: string[]) {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const ctx = await contextFromEnv(env);
  const plan = planOf(deployment, args[0] ?? fail("Usage: unsubscribe <plan>"));
  const account = await myAccount(ctx);
  console.log(`Cancelling "${plan.id}" …`);
  await send(await unsubscribe(ctx, plan, account.ref), ctx, protocolOf(ctx.networkId).accountAddress);
}

async function topupCmd(args: string[]) {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  const account = await myAccount(ctx);
  const amount = parseAmount(args[0]);
  console.log(`Adding ${formatAmount(amount)} to the account …`);
  await send(await deposit(ctx, account.ref, testToken(), amount), ctx, protocolOf(ctx.networkId).accountAddress);
}

async function withdrawCmd(args: string[]) {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  const account = await myAccount(ctx);
  const amount = parseAmount(args[0]);
  console.log(`Withdrawing ${formatAmount(amount)} …`);
  await send(await withdraw(ctx, account.ref, testToken(), amount), ctx, protocolOf(ctx.networkId).accountAddress);
}

async function closeCmd() {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  const account = await myAccount(ctx);
  const result = await closeAccount(ctx, account.ref);
  console.log(`Closing the account: ${formatAmount(tusdIn(account))} and ${ada(result.lovelace)} return to the owner …`);
  await send(result.built, ctx);
}

/** `charge`: one pass of the collector over every due subscription. */
async function chargeCmd() {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const ctx = await contextFromEnv(env);
  const { collectOnce } = await import("./collector.js");
  const collector = await chargingContext(env, ctx, deployment);
  const result = await collectOnce({ ctx: collector, fetcher: ctx.provider, networkId: ctx.networkId, plans: plansOf(deployment) });
  console.log(`${result.charged} charged, ${result.checked} checked.`);
}

/** Who charges: the collector's own key when the merchant lists it, else the CLI wallet. */
async function chargingContext(env: AllowanceEnv, ctx: Ctx, deployment: Deployment): Promise<Ctx> {
  const keys = await readChargeKeys(ctx, deployment.merchant);
  const own = paymentKeyHash(await ctx.wallet.getChangeAddress());
  const hasCollector = (process.env.COLLECTOR_MNEMONIC ?? "").trim() !== "" || existsSync(`.collector.${env.deploymentName}.local`);
  if (hasCollector) {
    const collector = await collectorWallet(env, ctx);
    if (keys.members.includes(collector.keyHash)) return collector.ctx;
  }
  if (!keys.members.includes(own)) fail("Neither this wallet nor the collector's key is one of the merchant's charging keys.");
  return ctx;
}

/** The collector's record of what it has seen and done, kept in a JSON file. */
const fileState = (path: string) => ({
  load: (): CollectorRecord => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as CollectorRecord) : { subscriptions: {} }),
  save: (record: CollectorRecord) => writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`),
});

async function collector() {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  const own = await collectorWallet(env, ctx);
  const pollMs = Number(process.env.COLLECTOR_POLL_MS ?? "") || 20_000;
  console.log(`Collector key ${own.keyHash}\n  address ${own.address} (${ada((await balances(ctx, own.address)).lovelace)})`);
  await runCollector({
    ctx: own.ctx,
    fetcher: ctx.provider,
    networkId: ctx.networkId,
    // Every merchant in the directory that lists this key as a charging key.
    plans: () => servedPlans(own.ctx, ctx.provider, ctx.networkId),
    state: fileState(`collector-state.${env.deploymentName}.json`),
    pollMs,
  });
}

/** `sweep`: gather the payments received at this wallet's address into plain funds. */
async function sweepCmd() {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  for (;;) {
    const swept = await sweepReceipts(ctx);
    if (!swept) break;
    console.log(`Gathering ${swept.count} payment(s) …`);
    await send(swept.built, ctx, await ctx.wallet.getChangeAddress());
  }
  console.log("Nothing left to gather.");
}

/**
 * One pass of `keeper`, with the merchant's admin wallet: gather the payments
 * received once a few have piled up (each arrives as its own output and holds
 * about 1.2 ADA the collector advanced), send ADA to the collector when it
 * runs low, and, on a test network, add test tokens to the demo account so
 * its subscriptions keep being charged. The last one uses the deposit anyone
 * may make: the keeper is not the account's owner and cannot take anything out.
 */
async function keepOnce(env: AllowanceEnv, ctx: Ctx, deployment: Deployment): Promise<void> {
  const own = await ctx.wallet.getChangeAddress();
  const pending = await listReceipts(ctx.provider, own);
  if (pending.length >= 12) {
    for (;;) {
      const swept = await sweepReceipts(ctx);
      if (!swept) break;
      console.log(`Gathering ${swept.count} payment(s) …`);
      await send(swept.built, ctx, own);
    }
  }

  // How much to keep in reserve: enough for hours by default, for days when
  // the keeper only runs now and then (a charge costs the collector about
  // 1.6 ADA: the fee, plus the ADA that travels with the payment).
  const reserve = (name: string, fallback: number) => BigInt(Math.round((Number(process.env[name] ?? "") || fallback) * 1_000_000));
  const collector = await collectorWallet(env, ctx);
  await fundTo(ctx, collector.address, reserve("KEEPER_COLLECTOR_MIN_ADA", 60), reserve("KEEPER_COLLECTOR_TOPUP_ADA", 150), "the collector");

  const demo = deployment.accounts?.demo;
  if (demo && env.deploymentName !== "mainnet") {
    const view = await awaitAccount(ctx.provider, demo, ctx.networkId);
    if (tusdIn(view) < reserve("KEEPER_ACCOUNT_MIN", 40)) {
      const amount = reserve("KEEPER_ACCOUNT_TOPUP", 60);
      if ((await balances(ctx, own)).tusd < amount) {
        console.log("Minting test tUSD …");
        await send(await mintTestTokens(ctx, amount > 500_000_000n ? amount : 500_000_000n), ctx, own);
      }
      console.log(`Adding ${formatAmount(amount)} to the demo account (it held ${formatAmount(tusdIn(view))}) …`);
      await send(await deposit(ctx, demo, testToken(), amount), ctx, protocolOf(ctx.networkId).accountAddress);
    }
  }
}

/**
 * `keeper`: what keeps a public demo running unattended, next to `collector`.
 * Runs `keepOnce` every 10 minutes (KEEPER_POLL_MS). Long-running.
 */
async function keeper() {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const ctx = await contextFromEnv(env);
  if (paymentKeyHash(await ctx.wallet.getChangeAddress()) !== deployment.merchant.keyHash) fail("MNEMONIC is not the deployment merchant's admin wallet.");
  const pollMs = Number(process.env.KEEPER_POLL_MS ?? "") || 10 * MIN;
  console.log(`Keeper running, checking every ${Math.round(pollMs / 1000)} s. Ctrl-C to stop.`);
  for (;;) {
    try {
      await keepOnce(env, ctx, deployment);
    } catch (error) {
      console.log(`✗ pass failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/**
 * Reproducible setup of a network. The protocol itself (its two scripts stored
 * on chain, its rule registered); the merchant and its plans; a collector
 * with its own charging key (the merchant's Settings is updated to list it);
 * and a demo subscriber (a throwaway wallet, funded by the merchant) with ONE
 * account that subscribes to two plans, is charged, and cancels one of them.
 * Every transaction is recorded in the deployment file. Safe to re-run: each
 * step runs once; `--demo` runs the demo again on a new account.
 */
async function deploy(args: string[]) {
  const env = requireEnv();
  const ctx = await contextFromEnv(env);
  const deployment = await ensureMerchant(env, ctx, "Northwind Studio");
  const adminAddress = await ctx.wallet.getChangeAddress();
  if (paymentKeyHash(adminAddress) !== deployment.merchant.keyHash) fail("MNEMONIC is not the deployment merchant's admin wallet.");
  const tx = (deployment.transactions ??= {});
  const accounts = (deployment.accounts ??= {});
  const save = () => saveDeployment(env.deploymentName, deployment);
  const accountAddress = protocolOf(ctx.networkId).accountAddress;
  await ensureProtocolFor(env, ctx, deployment);

  // The collector's own key: it can charge, and nothing else.
  const collector = await collectorWallet(env, ctx);
  console.log(`Collector: ${collector.address}`);
  const funded = await fundTo(ctx, collector.address, 40_000_000n, 150_000_000n, "the collector");
  if (funded) tx.fundCollector = funded;
  const wanted = [collector.keyHash, deployment.merchant.keyHash];
  if ((await readChargeKeys(ctx, deployment.merchant)).members.join() !== wanted.join()) {
    const rotated = await setChargeKeys(env, ctx, deployment, wanted);
    if (rotated.propose) tx.proposeChargeKeys = rotated.propose;
    tx.applyChargeKeys = rotated.apply;
  }
  deployment.merchant.chargeKeys = wanted;
  save();

  if (args.includes("--demo")) {
    for (const key of ["openAccount", "addSubscription", "chargeLive", "chargePro", "unsubscribe", "topUp"]) delete tx[key];
    delete accounts.demo;
  }
  if (tx.unsubscribe) {
    console.log("The demo account already exists. Re-run with --demo to create a new one.");
    console.log(`Saved ${save()}`);
    return;
  }

  // A throwaway demo subscriber: 40 ADA from the merchant, tUSD minted by itself.
  const subscriber = await localWallet(ctx, `.demo-subscriber.${env.deploymentName}.local`);
  console.log(`Demo subscriber: ${subscriber.address}`);
  const fundedSubscriber = await fundTo(ctx, subscriber.address, 25_000_000n, 40_000_000n, "the demo subscriber");
  if (fundedSubscriber) tx.fundDemoSubscriber = fundedSubscriber;
  if ((await balances(ctx, subscriber.address)).tusd < 150_000_000n && !accounts.demo) {
    console.log("Minting 300 tUSD for the demo subscriber …");
    tx.mintTestTokens = await send(await mintTestTokens(subscriber.ctx, 300_000_000n), ctx, subscriber.address);
    save();
  }

  const plans = plansOf(deployment);
  const live = plans.find((p) => p.id === "live")!;
  const pro = plans.find((p) => p.id === "pro")!;
  const team = plans.find((p) => p.id === "team") ?? pro;

  // One transaction opens the account with its first subscription.
  if (!accounts.demo) {
    console.log(`Subscribing to "live": opens the account with 60 tUSD …`);
    const opened = await subscribe(subscriber.ctx, live, { deposit: 60_000_000n, ...grantTtl(env) });
    tx.openAccount = await send(opened.built, ctx, accountAddress);
    accounts.demo = opened.ref;
    save();
  }
  const ref = accounts.demo;
  let view = await awaitAccount(ctx.provider, ref, ctx.networkId);
  // The same account takes two more subscriptions with one signature.
  if (!tx.addSubscription) {
    console.log(`Adding "pro" and "${team.id}" to the same account (one signature) …`);
    const added = await addAllowances(
      subscriber.ctx,
      ref,
      [planAllowance(pro, ctx.networkId), ...(team === pro ? [] : [planAllowance(team, ctx.networkId)])],
      grantTtl(env),
    );
    tx.addSubscription = await send(added.built, ctx, accountAddress);
    save();
    view = await awaitAccount(ctx.provider, ref, ctx.networkId, { until: (v) => v.allowances.length >= 2 });
  }

  // The collector charges what is due, with its own key.
  for (const [plan, name] of [[live, "chargeLive"], [pro, "chargePro"]] as const) {
    if (tx[name]) continue;
    console.log(`Charging "${plan.id}" (collector) …`);
    const before = tusdIn(view);
    const charged = await charge(collector.ctx, plan, ref);
    tx[name] = await send(charged.built, ctx, accountAddress);
    save();
    view = await awaitAccount(ctx.provider, ref, ctx.networkId, { until: (v) => tusdIn(v) < before });
  }

  // The subscriber cancels one subscription; the others go on.
  if (team !== pro && planSubscriptions(view, team, ctx.networkId).length > 0) {
    console.log(`Cancelling "${team.id}" (subscriber) …`);
    tx.unsubscribe = await send(await unsubscribe(subscriber.ctx, team, ref), ctx, accountAddress);
  } else tx.unsubscribe ??= tx.addSubscription!;
  console.log(`Saved ${save()}`);
}

async function agentDemoCmd(args: string[]) {
  const env = requireEnv();
  const deployment = requireDeployment(env);
  const ctx = await contextFromEnv(env);
  const { agentDemo } = await import("./agent.js");
  const owner = await localWallet(ctx, `.demo-subscriber.${env.deploymentName}.local`);
  const agent = await localWallet(ctx, `.demo-agent.${env.deploymentName}.local`);
  await fundTo(ctx, owner.address, 15_000_000n, 30_000_000n, "the agent's owner");
  await agentDemo(
    { provider: ctx, owner: owner.ctx, agent: agent.wallet, agentKeyHash: agent.keyHash },
    {
      deployment,
      save: () => saveDeployment(env.deploymentName, deployment),
      send: (built, address, signers) => send(built, ctx, address, signers),
      ttl: grantTtl(env),
    },
    args,
  );
}

// ---------------------------------------------------------------- dispatch

const COMMANDS: Record<string, (args: string[]) => Promise<void>> = {
  status,
  "token-mint": tokenMint,
  "merchant-init": merchantInit,
  "protocol-init": protocolInit,
  publish,
  "rotate-key": rotateKey,
  "agent-demo": agentDemoCmd,
  subscribe: subscribeCmd,
  unsubscribe: unsubscribeCmd,
  topup: topupCmd,
  withdraw: withdrawCmd,
  close: closeCmd,
  charge: chargeCmd,
  sweep: sweepCmd,
  collector,
  keeper,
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
