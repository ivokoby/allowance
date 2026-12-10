// Small chain reads every component needs. Only `IFetcher` calls, so they work
// with Blockfrost-compatible APIs (Demeter, Yaci) and with Koios alike.

import { deserializeAddress, type IFetcher, type UTxO } from "@meshsdk/core";

import { AllowanceError } from "./errors.js";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The chain's "now": the latest block's time (POSIX ms). Validity ranges built
 * from it never start ahead of the slot the node checks them against, as the
 * local clock can while the next block is pending.
 */
export async function chainTime(fetcher: IFetcher): Promise<number> {
  // Blockfrost-compatible APIs (Demeter, Yaci Store).
  try {
    const block = await fetcher.get("blocks/latest");
    const time = Number(block?.time);
    if (Number.isFinite(time) && time > 0) return time * 1000;
  } catch {
    // not a Blockfrost-compatible API
  }
  // Koios.
  try {
    const tip = await fetcher.get("tip");
    const time = Number((Array.isArray(tip) ? tip[0] : tip)?.block_time);
    if (Number.isFinite(time) && time > 0) return time * 1000;
  } catch {
    // fall through
  }
  throw new AllowanceError("INVALID_INPUT", "Could not read the latest block time from the provider");
}

/** The payment key hash behind an address (the key that must sign for it). */
export function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) {
    throw new AllowanceError("WRONG_PAYER", "This address has no payment key (is it a script address?)");
  }
  return pubKeyHash;
}

/**
 * A UTxO with an inline datum, without its datum hash. Some indexers (Yaci
 * Store) report a hash of a different CBOR encoding of the same datum, which
 * MeshJS rejects; the inline datum is what the ledger and the scripts use.
 */
export function withInlineDatumOnly(utxo: UTxO): UTxO {
  if (!utxo.output.plutusData || utxo.output.dataHash === undefined) return utxo;
  const { dataHash: _ignored, ...output } = utxo.output;
  return { ...utxo, output };
}

/** The quantity of `unit` held by a UTxO. */
export function quantityOf(utxo: UTxO, unit: string): bigint {
  return BigInt(utxo.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
}

/**
 * Wait until a submitted transaction is on chain (its outputs can be read).
 * With `address`, also wait until that address lists them: some indexers serve
 * a transaction before their address index catches up.
 */
export async function awaitTx(
  fetcher: IFetcher,
  txHash: string,
  options: { address?: string; timeoutMs?: number; pollMs?: number } = {},
): Promise<void> {
  const { address, timeoutMs = 240_000, pollMs = 3_000 } = options;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const outputs = await fetcher.fetchUTxOs(txHash);
      if (
        outputs.length > 0 &&
        (address === undefined ||
          (await fetcher.fetchAddressUTxOs(address)).some((u) => u.input.txHash === txHash))
      ) {
        return;
      }
    } catch {
      // not indexed yet
    }
    await wait(pollMs);
  }
  throw new AllowanceError("TX_REJECTED", `Transaction ${txHash} was not confirmed in time`);
}

/** Wait until the chain's latest block is at or after `time` (POSIX ms). */
export async function awaitChainTime(
  fetcher: IFetcher,
  time: number,
  options: { timeoutMs?: number; pollMs?: number } = {},
): Promise<void> {
  const { timeoutMs = 900_000, pollMs = 2_000 } = options;
  const deadline = Date.now() + timeoutMs;
  while ((await chainTime(fetcher)) < time) {
    if (Date.now() > deadline) throw new AllowanceError("NOT_DUE", "The chain did not reach the time in time");
    await wait(pollMs);
  }
}
