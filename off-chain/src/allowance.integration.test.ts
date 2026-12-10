import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, guard, mint, MeshWallet, type NativeScript, resolveNativeScriptHash, stringToHex, TxBuilder, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  addAllowances,
  type Allowance,
  applyChargeKeys,
  awaitAccount,
  awaitChainTime,
  awaitTx,
  chainTime,
  charge,
  chargeParts,
  chargeUsage,
  closeAccount,
  closeAccountParts,
  deposit,
  depositParts,
  deriveAccount,
  findAccounts,
  findSettingsUtxo,
  hasBundledBlueprint,
  launchMerchant,
  listReceipts,
  loadAccount,
  manageParts,
  merchantSubscriptions,
  mintTestTokens,
  nextState,
  openAccountParts,
  paymentKeyHash,
  periodEnd,
  type Plan,
  planAllowance,
  profilePlans,
  proposeChargeKeys,
  quantityOf,
  readChargeKeys,
  readDirectory,
  subscribe,
  testToken,
  type TxContext,
  unitOf,
  unsubscribe,
  verifyAccount,
  withdraw,
} from "./index.js";
import { resolveNetwork } from "./node.js";

// End-to-end test of the whole protocol on a real local devnet (Yaci DevKit).
// One subscriber, one account, two allowances:
//
// - a subscription to a merchant whose payout address, admin key and charging
//   key are three different wallets; the merchant later replaces its charging
//   key and the old one stops working;
// - a budget for an AI agent: a key with no funds that can only pay one
//   provider, in transactions the provider builds and pays for.
//
// Along the way every attack in the threat model that can be tried with a
// transaction is built exactly as an attacker would and refused by the
// on-chain rules. At the end the subscriber cancels, withdraws and closes the
// account, and gets everything back.
//
// It runs only when a devnet is up (INDEXER_URL, set by the devnet component's
// `just test` or `just dev`) and the blueprint is built; otherwise it skips, so
// `just test` stays green without a devnet.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Allowance on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but no bundled blueprint — build the on-chain component first.");
    });
  });
}

const TUSD = 1_000_000n; // 1 tUSD in units
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The devnet's time horizon is 5 minutes: keep validity ranges short.
const TTL = { ttlMs: 120_000 };

(canRun ? describe : describe.skip)("Allowance on a Yaci devnet", () => {
  it(
    "one account serves a merchant and an agent, refuses every attack, and returns everything",
    { timeout: 1_200_000 },
    async () => {
      const provider = new YaciProvider(indexerUrl, adminUrl);
      const network = await resolveNetwork({ kind: "yaci", url: indexerUrl, adminUrl }, "preprod", provider);
      const builder = new TxBuilder({ network, provider });

      async function newWallet(funded = true) {
        const brewed = MeshWallet.brew();
        const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
        const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
        await wallet.init();
        const address = await wallet.getChangeAddress();
        if (funded) {
          // A small UTxO usable as collateral, and funds to spend (Yaci tops up in ADA).
          await provider.addressTopup(address, "10");
          await provider.addressTopup(address, "1000");
          for (let i = 0; i < 60 && (await provider.fetchAddressUTxOs(address)).length < 2; i++) await wait(1000);
        }
        const ctx: TxContext = { builder, payer: wallet };
        return { wallet, address, keyHash: paymentKeyHash(address), ctx };
      }

      /** Sign (with the payer, or with `signers`), submit, wait until `address` shows the result. */
      async function send(built: BuiltTx, address?: string, signers?: MeshWallet[]): Promise<string> {
        await (signers ? built.sign({ signers }) : built.sign());
        try {
          await built.submit();
        } catch (error) {
          // The node's reason (e.g. a ledger rule) is in the cause.
          console.error("submit failed:", (error as { cause?: unknown }).cause);
          throw error;
        }
        await awaitTx(provider, built.txHash, { address, pollMs: 1000 });
        return built.txHash;
      }

      // Refused means the scripts failed while the transaction was evaluated
      // (not, say, a missing input), so it could never reach the chain.
      const refused = async (parts: Parameters<TxBuilder["build"]>[0], payer: MeshWallet) =>
        expect(builder.build(parts, { payer, canSelect: (u) => u.datum === undefined })).rejects.toMatchObject({
          code: "EVALUATION_FAILED",
        });

      const tokenUnit = unitOf(testToken());
      const tusdAt = async (address: string) =>
        (await provider.fetchAddressUTxOs(address)).reduce((s, u) => s + quantityOf(u, tokenUnit), 0n);
      const lovelaceAt = async (address: string) =>
        (await provider.fetchAddressUTxOs(address)).reduce((s, u) => s + quantityOf(u, "lovelace"), 0n);

      // The merchant: an admin wallet (governs Settings, publishes the plans),
      // a treasury that only receives, and a collector holding the hot key.
      const admin = await newWallet();
      const treasury = await newWallet(false);
      const collector = await newWallet();
      const subscriber = await newWallet();

      // ---- The merchant onboards and publishes its plan, in one transaction.
      const onboard = await launchMerchant(admin.ctx, {
        payoutAddress: treasury.address,
        chargeKeys: [collector.keyHash],
        profile: {
          name: "E2E Shop",
          token: testToken(),
          plans: [{ id: "e2e", title: "E2E plan", description: "", price: 10n * TUSD, interval: 60_000, suggestedPeriods: 3 }],
          publishedAt: Date.now(),
        },
      });
      await send(onboard.built, admin.address);
      const listed = (await readDirectory(provider, 0, { checkSettings: true })).find(
        (e) => e.profile.merchant.keyHash === onboard.merchant.keyHash,
      );
      expect(listed?.profile.name).toBe("E2E Shop");
      const plan: Plan = profilePlans(listed!.profile)[0]!;
      expect(plan).toEqual({ id: "e2e", merchant: onboard.merchant, token: testToken(), price: 10n * TUSD, interval: 60_000 });
      expect(plan.merchant.address).toBe(treasury.address);
      expect((await readChargeKeys(admin.ctx, plan.merchant)).members).toEqual([collector.keyHash]);

      // ---- The subscriber mints test tokens, then subscribes: with no
      // account yet, one transaction opens it with three periods' worth and
      // the subscription.
      await send(await mintTestTokens(subscriber.ctx, 100n * TUSD), subscriber.address);
      const sub = await subscribe(subscriber.ctx, plan, { deposit: 30n * TUSD, ...TTL });
      expect(sub.opened).toBe(true);
      const { ref, scripts } = sub;
      await send(sub.built, scripts.accountAddress);
      let view = await loadAccount(provider, ref, 0);
      expect(view.balance).toBe(30n * TUSD);
      expect(view.allowances).toEqual([{ ...planAllowance(plan, 0), anchor: sub.row.anchor, period: 0, accSpend: 0n }]);

      // The subscriber finds the account from its key alone (the pointer), and
      // the merchant through the notice.
      expect((await findAccounts(provider, subscriber.keyHash, 0)).map((a) => a.ref)).toEqual([ref]);
      let found = await merchantSubscriptions(provider, [plan], 0);
      expect(found.subscriptions.map((s) => [s.account.ref, s.index])).toEqual([[ref, 0]]);

      // ---- First charge: signed and paid by the collector's hot key, the
      // money lands in the treasury with a receipt.
      const first = await charge(collector.ctx, plan, ref);
      await send(first.built, scripts.accountAddress);
      view = await loadAccount(provider, ref, 0);
      const row = () => view.allowances[0]!;
      expect(view.balance).toBe(20n * TUSD);
      expect(row().period).toBe(periodEnd(row().anchor, plan.interval, row().anchor));
      expect(row().accSpend).toBe(plan.price);
      expect(await tusdAt(treasury.address)).toBe(plan.price);
      expect((await listReceipts(provider, treasury.address)).map((p) => p.receipt)).toEqual([
        { account: scripts.accountHash, label: "e2e", period: row().period },
      ]);
      // The admin key is not a charging key: the SDK says so before building.
      await expect(charge(admin.ctx, plan, ref)).rejects.toMatchObject({ code: "WRONG_PAYER" });

      // ---- Attacks on a charge. Each is the honest charge with one thing changed.
      const settingsUtxo = await findSettingsUtxo(admin.ctx, plan.merchant);
      async function window() {
        const now = await chainTime(provider);
        const end = periodEnd(row().anchor, plan.interval, now);
        return { now, validFrom: now, validUntil: Math.min(end - 1000, now + 30_000) };
      }
      const attempt = async (over: Partial<Parameters<typeof chargeParts>[0]> & { amount: bigint }) => {
        const w = await window();
        return chargeParts({
          view,
          index: 0,
          settingsUtxo,
          state: nextState(row().anchor, plan.interval, row(), w.now, over.amount),
          signers: [collector.keyHash],
          validFrom: w.validFrom,
          validUntil: w.validUntil,
          ...over,
        });
      };

      // A second charge in the same period (honest state bookkeeping).
      await refused(await attempt({ amount: plan.price }), collector.wallet);
      // The same, lying about the state (claims nothing was spent before).
      await refused(await attempt({ amount: plan.price, state: { period: row().period, accSpend: plan.price } }), collector.wallet);

      // ---- Attacks on the account itself.
      // Opening an account with a row backdated by one hour (it would allow two charges in a row).
      {
        const now = await chainTime(provider);
        const { utxos } = await builder.readPayer(subscriber.wallet);
        const seed = utxos.find((u) => u.datum === undefined)!;
        const forged = { ...ref, seed: { txHash: seed.txHash, outputIndex: seed.outputIndex } };
        const backdated: Allowance = { ...planAllowance(plan, 0), anchor: now - 3_600_000, period: 0, accSpend: 0n };
        await refused(openAccountParts(deriveAccount(forged, 0), forged, [backdated], 10n * TUSD, seed, { until: now + 120_000 }), subscriber.wallet);
      }
      // The owner adding a backdated row to an existing account.
      {
        const now = await chainTime(provider);
        const backdated: Allowance = { ...row(), label: "old", anchor: now - 3_600_000, period: 0, accSpend: 0n };
        await refused(manageParts({ view, rows: [...view.allowances, backdated], lovelace: view.lovelace + 2_000_000n, until: now + 120_000 }), subscriber.wallet);
      }
      // Anyone depositing a junk token (it would bloat the account until no charge fits).
      {
        const junkScript: NativeScript = { type: "sig", keyHash: collector.keyHash };
        const junkName = stringToHex("junk");
        const junkUnit = resolveNativeScriptHash(junkScript) + junkName;
        await refused(
          [
            ...depositParts(view, [
              { unit: junkUnit, quantity: "1000" },
              { unit: "lovelace", quantity: "2000000" }, // ADA is welcome; the junk token is not
            ]),
            mint.native({ script: junkScript, assets: { [junkName]: 1000n } }),
          ],
          collector.wallet,
        );
      }
      // Someone else closing the account.
      await refused([...closeAccountParts(view).slice(1), guard.pubKey({ keyHash: collector.keyHash })], collector.wallet);
      // Someone else managing it: emptying it, or rewriting the table in their favour.
      await refused(manageParts({ view, rows: view.allowances, tokens: 0n, signer: collector.keyHash }), collector.wallet);
      await refused(
        manageParts({ view, rows: [{ ...row(), maxSpend: 1_000n * TUSD }], signer: collector.keyHash }),
        collector.wallet,
      );

      // ---- The same account gets a second allowance: a weekly budget for an
      // AI agent. One signature by the owner; no new wallet, no new deposits.
      const agent = await newWallet(false); // the agent holds a key and no funds
      const apiProvider = await newWallet(); // the API the agent pays
      const lovelaceBefore = view.lovelace;
      const grant = await addAllowances(
        subscriber.ctx,
        ref,
        [{ label: "research-agent", spender: { kind: "key", hash: agent.keyHash }, recipient: apiProvider.address, token: testToken(), maxSpend: 8n * TUSD, interval: 600_000 }],
        TTL,
      );
      await send(grant.built, scripts.accountAddress);
      view = await awaitAccount(provider, ref, 0, { until: (v) => v.allowances.length === 2, pollMs: 1000 });
      expect(view.allowances[0]).toEqual(row());
      expect(view.lovelace).toBeGreaterThan(lovelaceBefore); // the bigger table brought its own lovelace
      expect((await findAccounts(provider, subscriber.keyHash, 0)).length).toBe(1);

      // The agent pays for a request: the provider builds and pays the
      // transaction, the agent only co-signs it.
      const call = await chargeUsage(apiProvider.ctx, ref, { label: "research-agent" }, 5n * TUSD);
      expect(call.left).toBe(3n * TUSD);
      await send(call.built, scripts.accountAddress, [agent.wallet, apiProvider.wallet]);
      view = await awaitAccount(provider, ref, 0, { until: (v) => v.allowances[1]!.accSpend === 5n * TUSD, pollMs: 1000 });
      expect(view.balance).toBe(15n * TUSD);
      expect(await tusdAt(apiProvider.address)).toBe(5n * TUSD);
      expect(view.allowances[0]).toEqual(row()); // the merchant's row did not move

      // Over the agent's budget: refused by the SDK and, built anyway, by the chain.
      await expect(chargeUsage(apiProvider.ctx, ref, { label: "research-agent" }, 4n * TUSD)).rejects.toMatchObject({ code: "OVER_LIMIT" });
      const agentRow = () => view.allowances[1]!;
      const agentAttempt = async (over: Partial<Parameters<typeof chargeParts>[0]> & { amount: bigint }) => {
        const now = await chainTime(provider);
        return chargeParts({
          view,
          index: 1,
          state: nextState(agentRow().anchor, agentRow().interval, agentRow(), now, over.amount),
          signers: [agent.keyHash],
          validFrom: now,
          validUntil: now + 30_000,
          ...over,
        });
      };
      await refused(await agentAttempt({ amount: 4n * TUSD }), apiProvider.wallet);
      // The provider charging without the agent's signature.
      await refused(await agentAttempt({ amount: 1n * TUSD, signers: [apiProvider.keyHash] }), apiProvider.wallet);
      // The agent's key paying anyone but its provider.
      await refused(await agentAttempt({ amount: 1n * TUSD, payTo: collector.address }), collector.wallet);
      // The agent's key resetting the merchant's row while it pays.
      await refused(
        await agentAttempt({
          amount: 1n * TUSD,
          rows: [{ ...row(), period: 0, accSpend: 0n }, { ...agentRow(), accSpend: 6n * TUSD }],
        }),
        apiProvider.wallet,
      );

      // ---- The merchant replaces its charging key (say the old one leaked).
      // Two transactions by the admin key; no subscriber signs anything.
      const newCollector = await newWallet();
      const proposal = await proposeChargeKeys(admin.ctx, plan.merchant, [newCollector.keyHash], { ttlMs: 20_000 });
      await send(proposal.built, admin.address);
      await awaitChainTime(provider, proposal.applyAt + 2_000, { pollMs: 1000 });
      await send(await applyChargeKeys(admin.ctx, plan.merchant), admin.address);
      for (let i = 0; i < 60; i++) {
        if ((await readChargeKeys(admin.ctx, plan.merchant)).members[0] === newCollector.keyHash) break;
        await wait(1000);
      }
      expect((await readChargeKeys(admin.ctx, plan.merchant)).members).toEqual([newCollector.keyHash]);

      // ---- Next period of the subscription.
      await awaitChainTime(provider, row().period + 2_000, { pollMs: 1000 });
      const rotated = await findSettingsUtxo(admin.ctx, plan.merchant);

      // The old key can no longer charge: the SDK refuses, and so does the chain.
      await expect(charge(collector.ctx, plan, ref)).rejects.toMatchObject({ code: "WRONG_PAYER" });
      await refused(await attempt({ amount: plan.price, settingsUtxo: rotated }), collector.wallet);
      const stolen = { settingsUtxo: rotated, signers: [newCollector.keyHash] };
      // More than the price in one period.
      await refused(await attempt({ amount: plan.price + 1n, ...stolen }), newCollector.wallet);
      // A leaked charging key paying itself instead of the treasury.
      await refused(await attempt({ amount: plan.price, payTo: newCollector.address, ...stolen }), newCollector.wallet);
      // Taking ADA out of the account along with the tokens.
      await refused(await attempt({ amount: plan.price, lovelaceTaken: 50_000n, ...stolen }), newCollector.wallet);
      // The subscriber charging itself to reset nothing: it is not a charging key.
      await refused(await attempt({ amount: plan.price, settingsUtxo: rotated, signers: [subscriber.keyHash] }), subscriber.wallet);
      // Raising its own budget while charging.
      await refused(
        await attempt({
          amount: plan.price,
          ...stolen,
          rows: [{ ...row(), maxSpend: 1_000n * TUSD, period: row().period + plan.interval, accSpend: plan.price }, agentRow()],
        }),
        newCollector.wallet,
      );

      // ---- The subscriber tops up, and the new key charges the new period.
      await send(await deposit(subscriber.ctx, ref, 5n * TUSD), scripts.accountAddress);
      view = await awaitAccount(provider, ref, 0, { until: (v) => v.balance === 20n * TUSD, pollMs: 1000 });
      found = await merchantSubscriptions(provider, [plan], 0);
      expect(found.subscriptions.length).toBe(1);
      const second = await charge(newCollector.ctx, plan, ref);
      await send(second.built, scripts.accountAddress);
      view = await awaitAccount(provider, ref, 0, { until: (v) => v.balance === 10n * TUSD, pollMs: 1000 });
      expect(await tusdAt(treasury.address)).toBe(2n * plan.price);
      expect((await listReceipts(provider, treasury.address)).length).toBe(2);

      // ---- The subscriber cancels the subscription: the agent's budget stays.
      await send(await unsubscribe(subscriber.ctx, plan, ref), scripts.accountAddress);
      view = await awaitAccount(provider, ref, 0, { until: (v) => v.allowances.length === 1, pollMs: 1000 });
      expect(view.allowances[0]!.label).toBe("research-agent");
      await expect(charge(newCollector.ctx, plan, ref)).rejects.toMatchObject({ code: "ALLOWANCE_NOT_FOUND" });
      expect((await merchantSubscriptions(provider, [plan], 0)).subscriptions).toEqual([]);

      // ---- Withdraw part of the balance, then close: everything comes back.
      await send(await withdraw(subscriber.ctx, ref, 4n * TUSD), scripts.accountAddress);
      view = await awaitAccount(provider, ref, 0, { until: (v) => v.balance === 6n * TUSD, pollMs: 1000 });
      const tusdBefore = await tusdAt(subscriber.address);
      const adaBefore = await lovelaceAt(subscriber.address);
      const closed = await closeAccount(subscriber.ctx, ref);
      expect(closed.tokens).toBe(6n * TUSD);
      await send(closed.built, subscriber.address);
      expect((await tusdAt(subscriber.address)) - tusdBefore).toBe(6n * TUSD);
      // The account's ADA, the two rule deposits and the pointer came back (minus the fee).
      expect((await lovelaceAt(subscriber.address)) - adaBefore).toBeGreaterThan(4_000_000n);
      expect(await verifyAccount(provider, ref, 0)).toMatchObject({ ok: false, code: "WALLET_NOT_FOUND" });
      expect(await findAccounts(provider, subscriber.keyHash, 0)).toEqual([]);
    },
  );
});
