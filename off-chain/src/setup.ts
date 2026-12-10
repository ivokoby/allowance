// One-time setup of the protocol on a network: store the two shared scripts on
// chain as reference scripts and register the rule's stake credential. Anyone
// can do it, once; after that every account uses what is already there.

import type { BuiltTx } from "@meshsdk/core";

import {
  awaitTx,
  findReferenceScripts,
  forgetReferenceScripts,
  protocolOf,
  publishReferenceScript,
  type ReferenceScripts,
  registerRules,
  type TxContext,
} from "./allowance/index.js";

export interface ProtocolSetup {
  references: ReferenceScripts;
  /** Hashes of the transactions this run submitted, by step. */
  transactions: Record<string, string>;
  /** Fees paid by this run, by step (lovelace). */
  fees: Record<string, bigint>;
}

/** Everything an error and its causes say, in one string. */
function describe(error: unknown): string {
  const seen: string[] = [];
  for (let e: unknown = error; e && seen.length < 5; e = (e as { cause?: unknown }).cause) {
    seen.push(e instanceof Error ? e.message : typeof e === "string" ? e : JSON.stringify(e));
  }
  return seen.join(" | ");
}

/**
 * Make sure the protocol is usable on the network of `ctx`: publish whichever
 * reference script is missing and register the rule if it is not yet. Safe to
 * run again: it does only what is left to do.
 */
export async function ensureProtocol(
  ctx: TxContext,
  options: { log?: (line: string) => void; registered?: boolean } = {},
): Promise<ProtocolSetup> {
  const log = options.log ?? (() => {});
  const provider = ctx.builder.provider!;
  const protocol = protocolOf(ctx.builder.network.networkId);
  const transactions: Record<string, string> = {};
  const fees: Record<string, bigint> = {};

  const send = async (step: string, built: BuiltTx, address?: string) => {
    await built.sign();
    await built.submit();
    await awaitTx(provider, built.txHash, { address, pollMs: 2000 });
    transactions[step] = built.txHash;
    fees[step] = built.fee;
    log(`${step}: ${built.txHash}`);
  };

  let references = await findReferenceScripts(ctx);
  for (const which of ["account", "rules"] as const) {
    if (references[which]) continue;
    await send(`reference script (${which})`, await publishReferenceScript(ctx, which), protocol.referenceAddress);
  }
  if (!references.account || !references.rules) {
    forgetReferenceScripts();
    for (let i = 0; i < 30; i++) {
      references = await findReferenceScripts(ctx);
      if (references.account && references.rules) break;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  if (!options.registered) {
    try {
      await send("register the rule", await registerRules(ctx));
    } catch (error) {
      // The ledger refuses to register a credential twice: then it is done.
      const text = describe(error);
      if (!/StakeKeyRegistered|already registered|AlreadyRegistered/i.test(text)) throw error;
      log("the rule is already registered");
    }
  }
  return { references, transactions, fees };
}
