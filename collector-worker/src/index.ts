// The Allowance collector as a scheduled Cloudflare Worker.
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

import "./wasm-shim";

// The libraries are loaded inside the handlers, not here: they draw random
// values as they start, which Workers only allow while handling an event.
const libraries = () => Promise.all([import("@meshsdk/core"), import("allowance-off-chain/collector")]);

interface Env {
  CARDANO_NETWORK?: string;
  COLLECTOR_MNEMONIC?: string;
}

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
type Network = keyof typeof NETWORK_IDS;

/** A run may not outlive the minute by much: the next one is already due. */
const BUDGET_MS = 30_000;
const CONFIRM_TIMEOUT_MS = 75_000;

async function collector(env: Env) {
  const network = (env.CARDANO_NETWORK ?? "preprod") as Network;
  if (!(network in NETWORK_IDS)) throw new Error(`Unknown CARDANO_NETWORK "${network}"`);
  const words = (env.COLLECTOR_MNEMONIC ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length < 12) throw new Error("COLLECTOR_MNEMONIC is not set: `just secret` in collector-worker/");

  const [{ KoiosProvider, MeshWallet, TxBuilder }, sdk] = await libraries();
  const networkId = NETWORK_IDS[network];
  const provider = new KoiosProvider(network === "mainnet" ? "api" : network);
  const wallet = new MeshWallet({ networkId, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await wallet.init();
  const ctx = { builder: new TxBuilder({ network, provider }), payer: wallet };
  return { ctx, provider, networkId, wallet, sdk };
}

async function pass(env: Env): Promise<{ charged: number; checked: number }> {
  const { ctx, provider, networkId, sdk } = await collector(env);
  return sdk.collectOnce({
    ctx,
    fetcher: provider,
    networkId,
    plans: () => sdk.servedPlans(ctx, provider, networkId),
    budgetMs: BUDGET_MS,
    confirmTimeoutMs: CONFIRM_TIMEOUT_MS,
  });
}

export default {
  async scheduled(_event: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    const { charged, checked } = await pass(env);
    console.log(`pass done: ${charged} charged, ${checked} checked`);
  },

  /** A health check: which key this collector charges with, and what it holds. Charges nothing. */
  async fetch(_request: Request, env: Env): Promise<Response> {
    try {
      const { wallet, provider } = await collector(env);
      const address = await wallet.getChangeAddress();
      const utxos = await provider.fetchAddressUTxOs(address);
      const lovelace = utxos.reduce((sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n);
      return Response.json({ ok: true, network: env.CARDANO_NETWORK ?? "preprod", address, ada: Number(lovelace) / 1_000_000 });
    } catch (error) {
      return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
