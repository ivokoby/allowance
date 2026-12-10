import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, guard, mint, MeshWallet, type NativeScript, resolveNativeScriptHash, stringToHex, TxBuilder, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  awaitChainTime,
  awaitTx,
  cancel,
  cancelParts,
  chainTime,
  charge,
  chargeParts,
  deriveSubscription,
  findSettingsUtxo,
  hasBundledBlueprint,
  launchMerchant,
  profilePlans,
  readDirectory,
  listNotices,
  loadSubscription,
  mintTestTokens,
  nextState,
  paymentKeyHash,
  periodEnd,
  type Plan,
  quantityOf,
  subscribe,
  subscribeParts,
  testToken,
  topUp,
  topUpParts,
  type TxContext,
  unitOf,
  verifySubscription,
} from "./index.js";
import { resolveNetwork } from "./node.js";

// End-to-end test of the whole protocol on a real local devnet (Yaci DevKit):
// a merchant onboards, a subscriber gets test tokens and subscribes, the
// merchant charges, every attack in the threat model that can be tried with a
// transaction is refused by the on-chain rules, the subscriber tops up, the
// merchant charges again in the next period, and the subscriber cancels and
// gets everything back.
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

(canRun ? describe : describe.skip)("Allowance on a Yaci devnet", () => {
  it(
    "subscribes, charges once per period, refuses every attack, tops up and cancels",
    { timeout: 900_000 },
    async () => {
      const provider = new YaciProvider(indexerUrl, adminUrl);
      const network = await resolveNetwork({ kind: "yaci", url: indexerUrl, adminUrl }, "preprod", provider);
      const builder = new TxBuilder({ network, provider });

      async function newWallet() {
        const brewed = MeshWallet.brew();
        const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
        const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
        await wallet.init();
        const address = await wallet.getChangeAddress();
        // A small UTxO usable as collateral, and funds to spend (Yaci tops up in ADA).
        await provider.addressTopup(address, "10");
        await provider.addressTopup(address, "1000");
        for (let i = 0; i < 60 && (await provider.fetchAddressUTxOs(address)).length < 2; i++) await wait(1000);
        const ctx: TxContext = { builder, payer: wallet };
        return { wallet, address, keyHash: paymentKeyHash(address), ctx };
      }

      /** Sign with the payer, submit, wait until `address` (if given) shows the result. */
      async function send(built: BuiltTx, address?: string): Promise<string> {
        await built.sign();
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

      const merchant = await newWallet();
      const subscriber = await newWallet();

      // ---- T1: the merchant onboards (Settings with its key as the only member)
      // and publishes its plan in the directory, in one transaction.
      const onboard = await launchMerchant(merchant.ctx, {
        profile: {
          name: "E2E Shop",
          token: testToken(),
          plans: [{ id: "e2e", title: "E2E plan", description: "", price: 10n * TUSD, interval: 60_000, suggestedPeriods: 3 }],
          publishedAt: Date.now(),
        },
      });
      await send(onboard.built, merchant.address);
      const listed = (await readDirectory(provider, 0, { checkSettings: true })).find(
        (e) => e.profile.merchant.keyHash === onboard.merchant.keyHash,
      );
      expect(listed?.profile.name).toBe("E2E Shop");
      const plan: Plan = profilePlans(listed!.profile)[0]!;
      expect(plan).toEqual({ id: "e2e", merchant: onboard.merchant, token: testToken(), price: 10n * TUSD, interval: 60_000 });
      const tokenUnit = unitOf(plan.token);

      // ---- T0: the subscriber mints test tokens.
      await send(await mintTestTokens(subscriber.ctx, 100n * TUSD), subscriber.address);

      // ---- T2: subscribe with three periods' worth.
      // The devnet's time horizon is 5 minutes: keep the validity short.
      const sub = await subscribe(subscriber.ctx, plan, 30n * TUSD, { ttlMs: 120_000 });
      await send(sub.built, sub.scripts.walletAddress);
      const { ref } = sub;
      let view = await loadSubscription(provider, plan, ref, 0);
      expect(view.balance).toBe(30n * TUSD);
      expect(view.lovelace).toBe(3_000_000n);
      expect(view.state).toEqual({ period: 0, accSpend: 0n });

      // The merchant finds the subscription through its notice.
      const notices = await listNotices(provider, plan.merchant, 0, { planIds: [plan.id] });
      expect(notices.map((n) => n.ref)).toContainEqual(ref);

      // ---- T3: first charge.
      const first = await charge(merchant.ctx, plan, ref);
      await send(first.built, sub.scripts.walletAddress);
      view = await loadSubscription(provider, plan, ref, 0);
      expect(view.balance).toBe(20n * TUSD);
      expect(view.state).toEqual({ period: periodEnd(ref.anchor, plan.interval, ref.anchor), accSpend: plan.price });
      const merchantTusd = async () =>
        (await provider.fetchAddressUTxOs(merchant.address)).reduce((s, u) => s + quantityOf(u, tokenUnit), 0n);
      expect(await merchantTusd()).toBe(plan.price);

      // ---- Attacks. Each transaction is built exactly as an attacker would,
      // and the on-chain scripts refuse it while it is evaluated.
      const settingsUtxo = await findSettingsUtxo(merchant.ctx, plan.merchant);
      // Refused means the scripts failed while the transaction was evaluated
      // (not, say, a missing input), so it could never reach the chain.
      const refused = async (parts: Parameters<TxBuilder["build"]>[0], payer: MeshWallet) =>
        expect(builder.build(parts, { payer })).rejects.toMatchObject({ code: "EVALUATION_FAILED" });

      async function window() {
        const now = await chainTime(provider);
        const end = periodEnd(ref.anchor, plan.interval, now);
        return { now, validFrom: now, validUntil: Math.min(end - 1000, now + 30_000) };
      }
      const attempt = async (over: Partial<Parameters<typeof chargeParts>[0]> & { amount: bigint }) => {
        const w = await window();
        return chargeParts({
          view,
          settingsUtxo,
          state: nextState(ref.anchor, plan.interval, view.state, w.now, over.amount),
          payoutAddress: plan.merchant.address,
          signer: plan.merchant.keyHash,
          validFrom: w.validFrom,
          validUntil: w.validUntil,
          ...over,
        });
      };

      // A2: a second charge in the same period (honest state bookkeeping).
      await refused(await attempt({ amount: plan.price }), merchant.wallet);
      // A7: the same, lying about the state (claims nothing was spent before).
      await refused(
        await attempt({ amount: plan.price, state: { period: view.state.period, accSpend: plan.price } }),
        merchant.wallet,
      );
      // A6: a subscription backdated by one hour (would allow two charges in a row).
      {
        const now = await chainTime(provider);
        const { utxos } = await builder.readPayer(subscriber.wallet);
        const seed = utxos.find((u) => u.datum === undefined)!;
        const backdated = { ...ref, seed: { txHash: seed.txHash, outputIndex: seed.outputIndex }, anchor: now - 3_600_000 };
        const scripts = deriveSubscription(plan, backdated, 0);
        await refused(subscribeParts(scripts, backdated, 10n * TUSD, seed, { until: now + 120_000 }), subscriber.wallet);
      }
      // A12: anyone depositing a junk token (it would bloat the wallet until no charge fits).
      {
        const junkScript: NativeScript = { type: "sig", keyHash: merchant.keyHash };
        const junkName = stringToHex("junk");
        const junkUnit = resolveNativeScriptHash(junkScript) + junkName;
        await refused(
          [
            ...topUpParts(view, [{ unit: junkUnit, quantity: "1000" }]),
            mint.native({ script: junkScript, assets: { [junkName]: 1000n } }),
          ],
          merchant.wallet,
        );
      }
      // A17: the merchant tries to close the subscriber's wallet.
      await refused([...cancelParts(view).slice(1), guard.pubKey({ keyHash: merchant.keyHash })], merchant.wallet);

      // ---- Next period: the merchant may charge again.
      await awaitChainTime(provider, view.state.period + 2_000, { pollMs: 1000 });

      // A1: more than the price in one period.
      await refused(await attempt({ amount: plan.price + 1n }), merchant.wallet);
      // A8: paying someone else (here, the subscriber's own address as a stand-in).
      await refused(await attempt({ amount: plan.price, payoutAddress: subscriber.address }), merchant.wallet);
      // A9: taking ADA out of the wallet along with the tokens.
      await refused(await attempt({ amount: plan.price, lovelaceTaken: 1_000_000n }), merchant.wallet);
      // A18: someone who is not the merchant charging (signed and paid by the subscriber).
      await refused(await attempt({ amount: plan.price, signer: subscriber.keyHash }), subscriber.wallet);

      // ---- T4: the subscriber tops up.
      await send(await topUp(subscriber.ctx, plan, ref, 5n * TUSD), sub.scripts.walletAddress);
      view = await loadSubscription(provider, plan, ref, 0);
      expect(view.balance).toBe(25n * TUSD);

      // ---- T3 again: the honest charge of the new period goes through.
      const second = await charge(merchant.ctx, plan, ref);
      await send(second.built, sub.scripts.walletAddress);
      view = await loadSubscription(provider, plan, ref, 0);
      expect(view.balance).toBe(15n * TUSD);
      expect(await merchantTusd()).toBe(2n * plan.price);

      // ---- T5: the subscriber cancels and gets everything back.
      const tusdBefore = (await provider.fetchAddressUTxOs(subscriber.address)).reduce((s, u) => s + quantityOf(u, tokenUnit), 0n);
      const closed = await cancel(subscriber.ctx, plan, ref);
      expect(closed.tokens).toBe(15n * TUSD);
      await send(closed.built, subscriber.address);
      const tusdAfter = (await provider.fetchAddressUTxOs(subscriber.address)).reduce((s, u) => s + quantityOf(u, tokenUnit), 0n);
      expect(tusdAfter - tusdBefore).toBe(15n * TUSD);
      expect(await verifySubscription(provider, plan, ref, 0)).toMatchObject({ ok: false, code: "WALLET_NOT_FOUND" });
    },
  );
});
