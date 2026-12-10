// An AI agent with a budget, paid from its owner's Allowance account: the
// same account that holds the owner's subscriptions. The owner adds one row to
// it: "this key may spend at most 50 tUSD a week, and only by paying this
// provider". The agent holds that key and nothing else: no funds, no access to
// the rest of the account.
//
// The agent works through tasks. For each one the API provider builds a
// payment and pays its fee; the agent only co-signs it. When a task costs more
// than what is left this week, the payment is refused: first by the SDK, then,
// built anyway, by the chain itself.
//
// The provider is the CLI wallet. The owner and the agent are throwaway
// wallets whose mnemonics stay in gitignored local files.

import type { BuiltTx, MeshWallet } from "@meshsdk/core";

import {
  type AccountRef,
  addAllowances,
  AllowanceError,
  availableNow,
  awaitAccount,
  balanceOf,
  chainTime,
  chargeUsage,
  deposit,
  findAccounts,
  loadAccount,
  mintTestTokens,
  openAccount,
  paymentKeyHash,
  protocolOf,
  removeAllowances,
  testToken,
  tryCharge,
  type NewAllowance,
  type TxContext,
  unitOf,
} from "./allowance/index.js";
import type { Deployment } from "./deployment.js";
import type { contextFromEnv } from "./node.js";

type Ctx = Awaited<ReturnType<typeof contextFromEnv>>;

/** What the agent does, and what the provider bills for it (tUSD). */
const TASKS: { say: string; cost: number }[] = [
  { say: "Search 40 papers on solid-state batteries", cost: 12 },
  { say: "Read and summarise the 12 most cited", cost: 18 },
  { say: "Draft a 3-page market report", cost: 15 },
  { say: "Translate the report into 5 languages", cost: 10 },
];

export const AGENT_LABEL = "research-agent";
const BUDGET = 50n;
const WEEK = 7 * 86_400_000;
const TUSD = 1_000_000n;
const fmt = (u: bigint) => `${Number(u) / 1e6} tUSD`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface AgentParties {
  /** The API provider: builds each payment and pays its fee. */
  provider: Ctx;
  /** The account's owner. */
  owner: TxContext;
  /** The agent's wallet: it only signs. */
  agent: MeshWallet;
  agentKeyHash: string;
}

export interface AgentDemoIo {
  deployment: Deployment;
  save: () => void;
  send: (built: BuiltTx, address?: string, signers?: MeshWallet[]) => Promise<string>;
  /** A shorter validity for a local devnet. */
  ttl?: { ttlMs?: number };
}

export async function agentDemo(parties: AgentParties, io: AgentDemoIo, args: string[]) {
  const { provider, owner, agent, agentKeyHash } = parties;
  const { deployment } = io;
  const fetcher = provider.provider;
  const networkId = provider.networkId;
  const accountAddress = protocolOf(networkId).accountAddress;
  const tusd = (view: { balances: Record<string, bigint> }) => balanceOf(view, testToken());
  const tx = (deployment.transactions ??= {});
  const providerAddress = await provider.wallet.getChangeAddress();
  const { changeAddress: ownerAddress, utxos } = await owner.builder.readPayer(owner.payer);
  const ownerKey = paymentKeyHash(ownerAddress);

  console.log(`\n🤖  Agent budget demo · the agent may spend ${BUDGET} tUSD a week, only with this provider\n`);

  const row: NewAllowance = {
    label: AGENT_LABEL,
    spender: { kind: "key", hash: agentKeyHash },
    recipient: providerAddress,
    token: testToken(),
    maxSpend: BUDGET * TUSD,
    interval: WEEK,
  };

  // The owner's tokens: enough for the week's budget.
  const held = utxos.reduce((s, u) => s + (u.value[unitOf(testToken())] ?? 0n), 0n);
  if (held < 60n * TUSD) {
    console.log("Owner mints 100 test tUSD …");
    await io.send(await mintTestTokens(owner, 100n * TUSD), ownerAddress);
  }

  let ref: AccountRef | undefined = (await findAccounts(fetcher, ownerKey, networkId))[0]?.ref;
  if (!ref) {
    console.log(`Owner opens an account with 60 tUSD and gives the agent its budget (one transaction) …`);
    const opened = await openAccount(owner, { token: testToken(), deposit: 60n * TUSD, allowances: [row], ...io.ttl });
    tx.agentGrant = await io.send(opened.built, accountAddress);
    ref = opened.ref;
    (deployment.accounts ??= {}).demo ??= ref;
    io.save();
  } else {
    let view = await loadAccount(fetcher, ref, networkId);
    const existing = view.allowances.findIndex((r) => r.label === AGENT_LABEL);
    if (existing >= 0 && args.includes("--fresh")) {
      console.log("Owner revokes the previous budget …");
      tx.agentRevoke = await io.send((await removeAllowances(owner, ref, [existing])).built, accountAddress);
      view = await awaitAccount(fetcher, ref, networkId, { until: (v) => v.allowances.every((r) => r.label !== AGENT_LABEL) });
    }
    if (view.allowances.every((r) => r.label !== AGENT_LABEL)) {
      console.log(`Owner adds a row to the account it already has: the agent's budget (one signature) …`);
      const added = await addAllowances(owner, ref, [row], io.ttl);
      tx.agentGrant = await io.send(added.built, accountAddress);
      io.save();
      view = await awaitAccount(fetcher, ref, networkId, { until: (v) => v.allowances.some((r) => r.label === AGENT_LABEL) });
    }
    if (tusd(view) < 60n * TUSD) {
      console.log("Owner adds 60 tUSD to the account …");
      const before = tusd(view);
      await io.send(await deposit(owner, ref, testToken(), 60n * TUSD), accountAddress);
      await awaitAccount(fetcher, ref, networkId, { until: (v) => tusd(v) > before });
    }
  }

  for (const [i, task] of TASKS.entries()) {
    const cost = BigInt(task.cost) * TUSD;
    const view = await loadAccount(fetcher, ref, networkId);
    const mine = view.allowances.find((r) => r.label === AGENT_LABEL)!;
    const left = availableNow(mine.anchor, mine.interval, mine.maxSpend, mine, await chainTime(fetcher));
    console.log(`\n[task ${i + 1}] ${task.say}`);
    console.log(`         costs ${fmt(cost)} · budget left this week: ${fmt(left)}`);
    try {
      const billed = await chargeUsage(provider, ref, { label: AGENT_LABEL }, cost);
      // The provider built and pays the transaction; the agent co-signs it.
      tx[`agentCharge${i + 1}`] = await io.send(billed.built, accountAddress, [agent, provider.wallet]);
      io.save();
      console.log(`         ✓ paid · ${fmt(billed.left)} left`);
      await awaitAccount(fetcher, ref, networkId, {
        until: (v) => v.allowances.some((r) => r.label === AGENT_LABEL && r.accSpend === billed.state.accSpend && r.period === billed.state.period),
      });
      await sleep(2_000);
    } catch (e) {
      if (!(e instanceof AllowanceError && e.code === "OVER_LIMIT")) throw e;
      console.log(`         ✗ SDK: ${e.message.replace(/\d+ units/, fmt(left))}`);
      console.log(`         The provider builds the payment anyway, to let the chain decide …`);
      try {
        await tryCharge(provider, ref, { label: AGENT_LABEL }, cost);
        console.log("         !! the chain accepted it: this should never happen");
      } catch (e2) {
        const why = e2 instanceof Error ? e2.message : String(e2);
        const evaluation = /script evaluation failed/.test(why) ? " (the allowances rule failed during script evaluation)" : "";
        console.log(`         ✗ chain: ${why.split(/\. |\n/)[0]}${evaluation}`);
      }
      const nextWeek = new Date(mine.period || mine.anchor + mine.interval).toISOString().slice(0, 16).replace("T", " ");
      console.log(`\n🛑  Budget used up. The agent pauses until ${nextWeek} UTC; the rest of the account was never within its reach.`);
      break;
    }
  }
}
