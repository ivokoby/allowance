// The keeper: what keeps a public demo running unattended, next to the
// collector. With the merchant's admin wallet it gathers the payments received
// once a few have piled up (each arrives as its own output and holds about
// 1.2 ADA the collector advanced), sends ADA to the collector when it runs
// low, and, on a test network, adds test tokens to a demo account so its
// subscriptions keep being charged. The last one uses the deposit anyone may
// make: the keeper is not the account's owner and cannot take anything out.
//
// Like the collector's pass, nothing here touches the file system or the
// process, so it runs in Node (the CLI) and in a scheduled worker.

import { type BuiltTx, type IFetcher, output } from "@meshsdk/core";

import { awaitAccount, balanceOf, listReceipts } from "./allowance/accounts.js";
import { awaitTx, quantityOf } from "./allowance/chain.js";
import { protocolOf, testToken, unitOf } from "./allowance/scripts.js";
import { buildTx, deposit, mintTestTokens, payerIdentity, sweepReceipts, type TxContext } from "./allowance/transactions.js";
import type { AccountRef } from "./allowance/types.js";

export interface KeeperOptions {
  /** The merchant's admin wallet: it receives the payments and pays the top-ups. */
  ctx: TxContext;
  fetcher: IFetcher;
  networkId: number;
  /** Where the collector keeps the ADA it pays charges with. */
  collectorAddress: string;
  /** A demo account to keep funded with test tokens (test networks only). */
  demoAccount?: AccountRef;
  /**
   * Reserves, in lovelace and in token units: top the collector up by
   * `collectorTopup` when it holds less than `collectorMin`, and the demo
   * account by `accountTopup` when it holds less than `accountMin`.
   */
  reserves?: Partial<Reserves>;
  /** Gather the payments received once this many wait (default 12). */
  sweepAt?: number;
  /** Stop starting transactions after this long (ms): the rest is left to the next pass. */
  budgetMs?: number;
  /** How long to wait for each transaction to confirm (ms, default 240 000). */
  confirmTimeoutMs?: number;
  log?: (line: string) => void;
}

export interface Reserves {
  collectorMin: bigint;
  collectorTopup: bigint;
  accountMin: bigint;
  accountTopup: bigint;
}

/** Enough for hours. A keeper that runs only now and then wants days: a charge costs the collector about 1.6 ADA. */
export const DEFAULT_RESERVES: Reserves = {
  collectorMin: 60_000_000n,
  collectorTopup: 150_000_000n,
  accountMin: 40_000_000n,
  accountTopup: 60_000_000n,
};

/** One pass. Returns how many transactions it sent. */
export async function keepOnce(options: KeeperOptions): Promise<number> {
  const { ctx, fetcher, networkId } = options;
  const log = options.log ?? ((line: string) => console.log(line));
  const reserves = { ...DEFAULT_RESERVES, ...options.reserves };
  const startedAt = Date.now();
  const inTime = () => options.budgetMs === undefined || Date.now() - startedAt <= options.budgetMs;
  const own = (await payerIdentity(ctx)).address;
  let sent = 0;

  // Each transaction waits for its confirmation: the next one spends its change.
  const send = async (built: BuiltTx, address: string, what: string): Promise<boolean> => {
    await built.sign();
    await built.submit();
    sent++;
    try {
      await awaitTx(fetcher, built.txHash, { address, timeoutMs: options.confirmTimeoutMs });
      log(`✓ ${what}: tx ${built.txHash}`);
      return true;
    } catch {
      log(`✓ ${what}: tx ${built.txHash} (submitted, not confirmed yet)`);
      return false;
    }
  };
  const plain = async (address: string) => (await fetcher.fetchAddressUTxOs(address)).filter((u) => !u.output.plutusData);

  if ((await listReceipts(fetcher, own)).length >= (options.sweepAt ?? 12)) {
    while (inTime()) {
      const swept = await sweepReceipts(ctx);
      if (!swept) break;
      if (!(await send(swept.built, own, `gathered ${swept.count} payment(s)`))) return sent;
    }
  }

  const collectorHolds = (await plain(options.collectorAddress)).reduce((sum, u) => sum + quantityOf(u, "lovelace"), 0n);
  if (collectorHolds < reserves.collectorMin && inTime()) {
    const built = await buildTx(ctx, "fund the collector", [output({ address: options.collectorAddress, value: { lovelace: reserves.collectorTopup } })]);
    if (!(await send(built, options.collectorAddress, `sent ${reserves.collectorTopup / 1_000_000n} ADA to the collector (it held ${collectorHolds / 1_000_000n})`))) return sent;
  }

  if (options.demoAccount && networkId === 0 && inTime()) {
    const token = testToken();
    const view = await awaitAccount(fetcher, options.demoAccount, networkId);
    const held = balanceOf(view, token);
    if (held < reserves.accountMin) {
      const mine = (await plain(own)).reduce((sum, u) => sum + quantityOf(u, unitOf(token)), 0n);
      if (mine < reserves.accountTopup) {
        const amount = reserves.accountTopup > 500_000_000n ? reserves.accountTopup : 500_000_000n;
        if (!(await send(await mintTestTokens(ctx, amount), own, "minted test tokens"))) return sent;
      }
      if (inTime()) {
        const built = await deposit(ctx, options.demoAccount, token, reserves.accountTopup);
        await send(built, protocolOf(networkId).accountAddress, `added ${reserves.accountTopup / 1_000_000n} test tokens to the demo account (it held ${held / 1_000_000n})`);
      }
    }
  }
  return sent;
}
