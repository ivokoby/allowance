import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  MeshWallet,
  type NetworkInput,
  TxBuilder,
  YaciProvider,
} from "@meshsdk/core";

import type { TxContext } from "./allowance/transactions.js";
import { type Deployment, parseDeployment } from "./deployment.js";

// Node-only helpers: reading configuration from the environment, wiring up a
// provider + a mnemonic wallet, and reading/writing the deployment file.
// Importing this in a browser bundle would pull in `node:fs` (via dotenv);
// browsers import the package root and sign with their own CIP-30 wallet.

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

// Demeter's Blockfrost-compatible API, authenticated by the key in the hostname.
const demeterUrl = (network: Network, apiKey: string) =>
  `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

// How this project reaches the chain. The choice is driven entirely by the
// shared ../.env, which is the cardano-init interface contract's connection
// seam — this code never names the tool that wrote it:
//
//   • INDEXER_URL set → a local devnet is up (e.g. Yaci DevKit). Use a
//     YaciProvider against its Blockfrost-compatible API; no API key is
//     needed, and the devnet's faucet (YACI_ADMIN_URL) can fund wallets.
//   • INDEXER_URL absent → Demeter's Blockfrost-compatible API, which needs
//     DEMETER_API_KEY.
export type ChainProvider = BlockfrostProvider | YaciProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; url: string };

export type AllowanceEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
  mnemonic: string[];
  /** "devnet" on a local devnet, else the public network's name. */
  deploymentName: string;
};

export type EnvResult = { ok: true; env: AllowanceEnv } | { ok: false; missing: string[] };

/**
 * Load configuration from the environment. Reads the given dotenv files (the
 * shared `../.env` for CARDANO_NETWORK + the infrastructure connection details,
 * and the gitignored `.env.local` for secrets) without overriding anything
 * already set in `process.env`.
 *
 * Local devnet (INDEXER_URL set): requires MNEMONIC. Demeter (INDEXER_URL
 * absent): requires DEMETER_API_KEY and MNEMONIC.
 */
export function loadEnv(envFiles = ["../.env", ".env.local", ".env"]): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }

  const network = (process.env.CARDANO_NETWORK ?? "preprod") as Network;
  const mnemonicRaw = process.env.MNEMONIC ?? "";
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();

  const missing: string[] = [];
  if (!(network in NETWORK_IDS)) missing.push("CARDANO_NETWORK (one of preview|preprod|mainnet)");

  // The connection seam: a local devnet (INDEXER_URL) wins over Demeter.
  let provider: ProviderConfig;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else {
    const apiKey = (process.env.DEMETER_API_KEY ?? "").trim();
    if (!apiKey) missing.push("DEMETER_API_KEY (or start a local devnet: INDEXER_URL)");
    provider = {
      kind: "blockfrost",
      url: demeterUrl(network in NETWORK_IDS ? network : "preprod", apiKey),
    };
  }

  if (!mnemonicRaw.trim()) missing.push("MNEMONIC");
  if (missing.length > 0) return { ok: false, missing };

  return {
    ok: true,
    env: {
      network,
      networkId: NETWORK_IDS[network],
      provider,
      mnemonic: mnemonicRaw.trim().split(/\s+/),
      deploymentName: provider.kind === "yaci" ? "devnet" : network,
    },
  };
}

/** Construct the chain provider described by the resolved environment. */
export function createProvider(config: ProviderConfig): ChainProvider {
  if (config.kind === "yaci") {
    // Two-arg form wires up the faucet/topup admin API when available.
    return config.adminUrl ? new YaciProvider(config.url, config.adminUrl) : new YaciProvider(config.url);
  }
  // A URL (not a project id) selects Mesh's custom-endpoint mode.
  return new BlockfrostProvider(config.url);
}

/**
 * The network to build for. A public network is known by name. A local devnet
 * is described as a `customNetwork` with its own slot clock (it restarts with a
 * new genesis): its slot length and epoch length from the indexer's `/genesis`
 * when it serves one (else 1 s slots), and its start from the latest block.
 */
export async function resolveNetwork(
  config: ProviderConfig,
  network: Network,
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (config.kind !== "yaci") return network;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store): keep the devnet default of 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

/** A mnemonic-backed wallet that reads and submits through `provider`. */
export async function mnemonicWallet(
  words: string[],
  networkId: 0 | 1,
  provider: ChainProvider,
): Promise<MeshWallet> {
  // The wallet and the builder share this one provider object on purpose:
  // MeshWallet reads its UTxOs through the provider's shared cache, and a
  // submit clears that cache, so the next build sees the UTxOs the last one
  // spent as gone.
  const wallet = new MeshWallet({
    networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  return wallet;
}

/** Everything a command needs: provider, builder, the env's wallet as payer. */
export async function contextFromEnv(env: AllowanceEnv): Promise<
  TxContext & { provider: ChainProvider; wallet: MeshWallet; networkId: 0 | 1 }
> {
  const provider = createProvider(env.provider);
  const network = await resolveNetwork(env.provider, env.network, provider);
  const builder = new TxBuilder({ network, provider });
  const wallet = await mnemonicWallet(env.mnemonic, env.networkId, provider);
  return { builder, payer: wallet, provider, wallet, networkId: env.networkId };
}

/**
 * On a local Yaci devnet, fund an address from the built-in faucet. No-op
 * elsewhere. `ada` is in ADA (Yaci's top-up unit), not lovelace.
 */
export async function topupOnDevnet(provider: ChainProvider, address: string, ada: string): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}

// ------------------------------------------------------------ deployments

/**
 * Where a network's deployment lives: ../deployments/<name>.json from the
 * off-chain folder, or ALLOWANCE_DEPLOYMENT when set.
 */
export function deploymentPath(name: string): string {
  const override = (process.env.ALLOWANCE_DEPLOYMENT ?? "").trim();
  return resolve(override || `../deployments/${name}.json`);
}

export function loadDeployment(name: string): Deployment | null {
  const path = deploymentPath(name);
  if (!existsSync(path)) return null;
  return parseDeployment(JSON.parse(readFileSync(path, "utf-8")));
}

export function saveDeployment(name: string, deployment: Deployment): string {
  const path = deploymentPath(name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(deployment, null, 2)}\n`);
  return path;
}

export { collectOnce, runCollector, servedPlans, type CollectorOptions, type CollectorRecord } from "./collector.js";
export { DEFAULT_RESERVES, keepOnce, type KeeperOptions, type Reserves } from "./keeper.js";
