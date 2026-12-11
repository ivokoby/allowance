// The Allowance collector, and the keeper of its demo, as a scheduled
// Cloudflare Worker.
//
// Cardano scripts never run by themselves: someone has to submit each charge.
// This worker is that someone, hosted: Cloudflare wakes it once a minute, it
// reads every open account, and it charges the allowances that are due for
// every merchant that lists its key as a charging key. It is the same pass
// `just collector` runs on a machine of your own (off-chain/src/collector.ts).
//
// It reads the chain through Koios, which needs no key, and signs with
// COLLECTOR_MNEMONIC, a secret of the worker. That key holds only the ADA for
// fees, and the on-chain rule lets it do one thing: charge inside each
// allowance's limit, paying the merchant.
//
// Every ten minutes it can also run the keeper (off-chain/src/keeper.ts),
// which keeps a public demo alive: it needs KEEPER_MNEMONIC, the merchant's
// admin wallet, and does nothing without it.

import "./wasm-shim";

import preprod from "../../deployments/preprod.json";

// The libraries are loaded inside the handlers, not here: they draw random
// values as they start, which Workers only allow while handling an event.
const libraries = () =>
  Promise.all([import("@meshsdk/core"), import("allowance-off-chain/collector"), import("allowance-off-chain/keeper")]);

interface Env {
  CARDANO_NETWORK?: string;
  /** The collector's key. */
  COLLECTOR_MNEMONIC?: string;
  /** Optional: the merchant's admin wallet, for the keeper. */
  KEEPER_MNEMONIC?: string;
  /** Optional: an ISO date after which the worker does nothing (a demo should not run forever). */
  STOP_AFTER?: string;
  /** Optional reserves of the keeper, in ADA and in test tokens. */
  KEEPER_COLLECTOR_MIN_ADA?: string;
  KEEPER_COLLECTOR_TOPUP_ADA?: string;
  KEEPER_ACCOUNT_MIN?: string;
  KEEPER_ACCOUNT_TOPUP?: string;
}

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
type Network = keyof typeof NETWORK_IDS;

/** The cron of the keeper in wrangler.jsonc; every other one is the collector's. */
const KEEPER_CRON = "*/10 * * * *";

/** A collector's run may not outlive its minute by much: the next one is already due. */
const BUDGET_MS = 30_000;
const CONFIRM_TIMEOUT_MS = 75_000;
/** The keeper has ten minutes between runs. */
const KEEPER_BUDGET_MS = 240_000;
const KEEPER_CONFIRM_TIMEOUT_MS = 150_000;

const wordsOf = (mnemonic?: string) => (mnemonic ?? "").trim().split(/\s+/).filter(Boolean);

async function connect(env: Env, words: string[]) {
  const network = (env.CARDANO_NETWORK ?? "preprod") as Network;
  if (!(network in NETWORK_IDS)) throw new Error(`Unknown CARDANO_NETWORK "${network}"`);
  const [{ KoiosProvider, MeshWallet, TxBuilder }, collecting, keeping] = await libraries();
  const networkId = NETWORK_IDS[network];
  const provider = new KoiosProvider(network === "mainnet" ? "api" : network);
  const wallet = new MeshWallet({ networkId, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await wallet.init();
  const ctx = { builder: new TxBuilder({ network, provider }), payer: wallet };
  return { network, networkId, provider, wallet, ctx, collecting, keeping };
}

function collectorWords(env: Env): string[] {
  const words = wordsOf(env.COLLECTOR_MNEMONIC);
  if (words.length < 12) throw new Error("COLLECTOR_MNEMONIC is not set: `just secret` in collector-worker/");
  return words;
}

async function collect(env: Env): Promise<void> {
  const { ctx, provider, networkId, collecting } = await connect(env, collectorWords(env));
  const { charged, checked } = await collecting.collectOnce({
    ctx,
    fetcher: provider,
    networkId,
    plans: () => collecting.servedPlans(ctx, provider, networkId),
    budgetMs: BUDGET_MS,
    confirmTimeoutMs: CONFIRM_TIMEOUT_MS,
  });
  console.log(`collector: ${charged} charged, ${checked} checked`);
}

async function keep(env: Env): Promise<void> {
  const words = wordsOf(env.KEEPER_MNEMONIC);
  if (words.length < 12) return; // no keeper on this deployment
  const collector = await connect(env, collectorWords(env));
  const collectorAddress = await collector.wallet.getChangeAddress();
  const { ctx, provider, network, networkId, keeping } = await connect(env, words);

  const amount = (value?: string) => (Number(value ?? "") > 0 ? BigInt(Math.round(Number(value) * 1_000_000)) : undefined);
  const given = {
    collectorMin: amount(env.KEEPER_COLLECTOR_MIN_ADA),
    collectorTopup: amount(env.KEEPER_COLLECTOR_TOPUP_ADA),
    accountMin: amount(env.KEEPER_ACCOUNT_MIN),
    accountTopup: amount(env.KEEPER_ACCOUNT_TOPUP),
  };
  const sent = await keeping.keepOnce({
    ctx,
    fetcher: provider,
    networkId,
    collectorAddress,
    demoAccount: network === "preprod" ? preprod.accounts?.demo : undefined,
    reserves: Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)),
    budgetMs: KEEPER_BUDGET_MS,
    confirmTimeoutMs: KEEPER_CONFIRM_TIMEOUT_MS,
  });
  console.log(`keeper: ${sent} transaction(s)`);
}

const stopped = (env: Env) => {
  const until = Date.parse(env.STOP_AFTER ?? "");
  return Number.isFinite(until) && Date.now() > until;
};

export default {
  async scheduled(event: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    if (stopped(env)) return;
    await (event.cron === KEEPER_CRON ? keep(env) : collect(env));
  },

  /** A health check: which key this collector charges with, and what it holds. Sends nothing. */
  async fetch(_request: Request, env: Env): Promise<Response> {
    try {
      const { wallet, provider, network } = await connect(env, collectorWords(env));
      const address = await wallet.getChangeAddress();
      const utxos = await provider.fetchAddressUTxOs(address);
      const lovelace = utxos.reduce((sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n);
      return Response.json({
        ok: true,
        network,
        address,
        ada: Number(lovelace) / 1_000_000,
        keeper: wordsOf(env.KEEPER_MNEMONIC).length >= 12,
        stopped: stopped(env),
        stopAfter: env.STOP_AFTER ?? null,
      });
    } catch (error) {
      return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
