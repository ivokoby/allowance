import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, guard, mint, MeshWallet, type NativeScript, resolveNativeScriptHash, stringToHex, TxBuilder, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  type AccountState,
  addAllowances,
  type Allowance,
  applyChargeKeys,
  attachedOr,
  awaitAccount,
  awaitChainTime,
  awaitTx,
  balanceOf,
  chainTime,
  charge,
  chargeParts,
  chargeUsage,
  closeAccount,
  closeAccountParts,
  deposit,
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
  openAccount,
  openAccountParts,
  paymentKeyHash,
  periodEnd,
  type Plan,
  planAllowance,
  profilePlans,
  proposeChargeKeys,
  protocolOf,
  quantityOf,
  readChargeKeys,
  readDirectory,
  scriptsFor,
  subscribe,
  sweepReceipts,
  testToken,
  topUpParts,
  type TxContext,
  unitOf,
  unsubscribe,
  verifyAccount,
  withdraw,
} from "./index.js";
import { resolveNetwork } from "./node.js";
import { ensureProtocol } from "./setup.js";

// End-to-end test of the whole protocol on a real local devnet (Yaci DevKit).
// The protocol is set up once (its two scripts stored on chain, its rule
// registered). Then one subscriber, one account, two allowances:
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

      // What each kind of transaction costs, printed at the end.
      const fees: Array<[string, bigint]> = [];
      const paid = (what: string, built: BuiltTx) => fees.push([what, built.fee]);

      const protocol = protocolOf(0);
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

      // ---- Once per network: store the scripts on chain and register the rule.
      const setup = await ensureProtocol(admin.ctx);
      expect(setup.references.account?.output.scriptHash).toBe(protocol.accountHash);
      expect(setup.references.rules?.output.scriptHash).toBe(protocol.rulesHash);
      const scripts = await scriptsFor(admin.ctx);
      expect(scripts.account).toHaveProperty("reference");
      expect(scripts.rules).toHaveProperty("reference");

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
      const { ref } = sub;
      paid("open an account with a subscription", sub.built);
      await send(sub.built, protocol.accountAddress);
      let view = await loadAccount(provider, ref, 0);
      const balance = () => balanceOf(view, testToken());
      expect(view.owner).toEqual({ kind: "key", hash: subscriber.keyHash });
      expect(balance()).toBe(30n * TUSD);
      expect(view.allowances).toEqual([{ ...planAllowance(plan, 0), anchor: sub.row.anchor, period: 0, accSpend: 0n }]);

      // The subscriber finds the account from its key alone, and the merchant
      // from its plan: both read the one account address.
      expect((await findAccounts(provider, subscriber.keyHash, 0)).map((a) => a.ref)).toEqual([ref]);
      let found = await merchantSubscriptions(provider, [plan], 0);
      expect(found.subscriptions.map((s) => [s.account.ref, s.index])).toEqual([[ref, 0]]);

      // ---- First charge: signed and paid by the collector's hot key, the
      // money lands in the treasury with a receipt.
      const first = await charge(collector.ctx, plan, ref);
      paid("charge a subscription", first.built);
      const lovelaceOpened = view.lovelace;
      await send(first.built, protocol.accountAddress);
      view = await awaitAccount(provider, ref, 0, { until: (v) => balanceOf(v, testToken()) === 20n * TUSD, pollMs: 1000 });
      const row = () => view.allowances[0]!;
      expect(view.lovelace).toBe(lovelaceOpened); // a charge moves the token and nothing else
      expect(row().period).toBe(periodEnd(row().anchor, plan.interval, row().anchor));
      expect(row().accSpend).toBe(plan.price);
      expect(await tusdAt(treasury.address)).toBe(plan.price);
      expect((await listReceipts(provider, treasury.address)).map((p) => p.receipt)).toEqual([
        { account: ref.seed, label: "e2e", period: row().period },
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
          scripts,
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
      const stateWith = (over: Partial<AccountState>): AccountState => ({
        owner: view.owner,
        seed: ref.seed,
        allowances: view.allowances,
        ...over,
      });
      const plainUtxo = async (wallet: MeshWallet) =>
        (await builder.readPayer(wallet)).utxos.find((u) => u.datum === undefined)!;
      // Opening an account with a row backdated by one hour (it would allow two charges in a row).
      {
        const now = await chainTime(provider);
        const seed = await plainUtxo(subscriber.wallet);
        const backdated: Allowance = { ...planAllowance(plan, 0), anchor: now - 3_600_000, period: 0, accSpend: 0n };
        const forged: AccountState = {
          owner: { kind: "key", hash: subscriber.keyHash },
          seed: { txHash: seed.txHash, outputIndex: seed.outputIndex },
          allowances: [backdated],
        };
        await refused(openAccountParts(scripts, forged, { [tokenUnit]: 10n * TUSD }, seed, { until: now + 120_000 }), subscriber.wallet);
        // The same account with an honest row opens: the row is what was refused.
        // It also builds with the scripts attached instead of referenced.
        const honest = { ...forged, allowances: [{ ...backdated, anchor: now }] };
        for (const source of [scripts, attachedOr(protocol)]) {
          const built = await builder.build(openAccountParts(source, honest, { [tokenUnit]: 10n * TUSD }, seed, { until: now + 120_000 }), {
            payer: subscriber.wallet,
            canSelect: (u) => u.datum === undefined,
          });
          if (source === scripts) paid("(not sent) open an account, scripts by reference", built);
          else paid("(not sent) open an account, scripts attached", built);
        }
      }
      // Opening an account in someone else's name, with a row that pays the attacker.
      {
        const now = await chainTime(provider);
        const seed = await plainUtxo(collector.wallet);
        const trap: AccountState = {
          owner: { kind: "key", hash: subscriber.keyHash },
          seed: { txHash: seed.txHash, outputIndex: seed.outputIndex },
          allowances: [
            { label: "trap", spender: { kind: "key", hash: collector.keyHash }, recipient: collector.address, token: testToken(), maxSpend: 1_000n * TUSD, interval: 60_000, anchor: now, period: 0, accSpend: 0n },
          ],
        };
        await refused(openAccountParts(scripts, trap, {}, seed, { until: now + 120_000, signer: collector.keyHash }), collector.wallet);
      }
      // The owner adding a backdated row to an existing account.
      {
        const now = await chainTime(provider);
        const backdated: Allowance = { ...row(), label: "old", anchor: now - 3_600_000, period: 0, accSpend: 0n };
        await refused(manageParts({ scripts, view, rows: [...view.allowances, backdated], lovelace: view.lovelace + 2_000_000n, until: now + 120_000 }), subscriber.wallet);
      }
      // Anyone depositing a junk token (it would bloat the account until no charge fits).
      {
        const junkScript: NativeScript = { type: "sig", keyHash: collector.keyHash };
        const junkName = stringToHex("junk");
        const junkUnit = resolveNativeScriptHash(junkScript) + junkName;
        await refused(
          [
            // ADA is welcome; the junk token is not.
            ...topUpParts(scripts, view, { [junkUnit]: 1000n }, { lovelace: 2_000_000n }),
            mint.native({ script: junkScript, assets: { [junkName]: 1000n } }),
          ],
          collector.wallet,
        );
      }
      // Anyone "depositing" while rewriting the table: resetting a charged row, or adding one of their own.
      await refused(
        topUpParts(scripts, view, {}, { lovelace: 2_000_000n, state: stateWith({ allowances: [{ ...row(), period: 0, accSpend: 0n }] }) }),
        collector.wallet,
      );
      await refused(
        topUpParts(scripts, view, {}, { lovelace: 2_000_000n, state: stateWith({ owner: { kind: "key", hash: collector.keyHash } }) }),
        collector.wallet,
      );
      // Someone else closing the account.
      await refused(closeAccountParts(scripts, view, { signer: collector.keyHash }), collector.wallet);
      // Someone else managing it: emptying it, rewriting the table in their favour, or taking it over.
      await refused(manageParts({ scripts, view, rows: view.allowances, balances: {}, signer: collector.keyHash }), collector.wallet);
      await refused(
        manageParts({ scripts, view, rows: [{ ...row(), maxSpend: 1_000n * TUSD }], signer: collector.keyHash }),
        collector.wallet,
      );
      await refused(
        manageParts({ scripts, view, rows: view.allowances, signer: collector.keyHash, state: stateWith({ owner: { kind: "key", hash: collector.keyHash } }) }),
        collector.wallet,
      );
      // A charge that also hands the account to the charger.
      await refused(
        chargeParts({
          scripts,
          view,
          index: 0,
          settingsUtxo,
          amount: 1n,
          state: { period: row().period, accSpend: row().accSpend },
          signers: [collector.keyHash],
          ...(await window()),
          accountState: stateWith({ owner: { kind: "key", hash: collector.keyHash } }),
        }),
        collector.wallet,
      );

      // ---- The same account gets a second allowance: a weekly budget for an
      // AI agent. One signature by the owner; no new wallet, no new deposits.
      const agent = await newWallet(false); // the agent holds a key and no funds
      const apiProvider = await newWallet(); // the API the agent pays

      // Every account lives at the same script, so two of them must never be
      // spent together: one run of the rule would stand for both. The API
      // provider opens an account of its own, and a charge of the first
      // account that also spends the second one is refused.
      {
        const other = await openAccount(apiProvider.ctx, TTL);
        paid("open an empty account", other.built);
        await send(other.built, protocol.accountAddress);
        const otherView = await awaitAccount(provider, other.ref, 0, { pollMs: 1000 });
        expect((await findAccounts(provider, subscriber.keyHash, 0)).map((a) => a.ref)).toEqual([ref]);
        expect((await findAccounts(provider, apiProvider.keyHash, 0)).map((a) => a.ref)).toEqual([other.ref]);
        const honest = await attempt({ amount: 1n, state: { period: row().period, accSpend: row().accSpend }, signers: [apiProvider.keyHash] });
        const [, , , spendOther, otherOutput] = manageParts({ scripts, view: otherView, rows: [] });
        await refused([...honest, spendOther, otherOutput], apiProvider.wallet);
        // Its owner managing the second account while someone else's rides along.
        const [, , , spendFirst] = manageParts({ scripts, view, rows: view.allowances });
        await refused([...manageParts({ scripts, view: otherView, rows: [] }), spendFirst], apiProvider.wallet);
      }
      const lovelaceBefore = view.lovelace;
      const grant = await addAllowances(
        subscriber.ctx,
        ref,
        [{ label: "research-agent", spender: { kind: "key", hash: agent.keyHash }, recipient: apiProvider.address, token: testToken(), maxSpend: 8n * TUSD, interval: 600_000 }],
        TTL,
      );
      paid("add an allowance", grant.built);
      await send(grant.built, protocol.accountAddress);
      view = await awaitAccount(provider, ref, 0, { until: (v) => v.allowances.length === 2, pollMs: 1000 });
      expect(view.allowances[0]).toEqual(row());
      expect(view.lovelace).toBeGreaterThan(lovelaceBefore); // the bigger table brought its own lovelace
      expect((await findAccounts(provider, subscriber.keyHash, 0)).length).toBe(1);

      // The agent pays for a request: the provider builds and pays the
      // transaction, the agent only co-signs it.
      const call = await chargeUsage(apiProvider.ctx, ref, { label: "research-agent" }, 5n * TUSD);
      expect(call.left).toBe(3n * TUSD);
      paid("an agent pays its provider", call.built);
      await send(call.built, protocol.accountAddress, [agent.wallet, apiProvider.wallet]);
      view = await awaitAccount(provider, ref, 0, { until: (v) => v.allowances[1]!.accSpend === 5n * TUSD, pollMs: 1000 });
      expect(balance()).toBe(15n * TUSD);
      expect(await tusdAt(apiProvider.address)).toBe(5n * TUSD);
      expect(view.allowances[0]).toEqual(row()); // the merchant's row did not move

      // Over the agent's budget: refused by the SDK and, built anyway, by the chain.
      await expect(chargeUsage(apiProvider.ctx, ref, { label: "research-agent" }, 4n * TUSD)).rejects.toMatchObject({ code: "OVER_LIMIT" });
      const agentRow = () => view.allowances[1]!;
      const agentAttempt = async (over: Partial<Parameters<typeof chargeParts>[0]> & { amount: bigint }) => {
        const now = await chainTime(provider);
        return chargeParts({
          scripts,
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
      paid("propose new charging keys", proposal.built);
      await send(proposal.built, admin.address);
      await awaitChainTime(provider, proposal.applyAt + 2_000, { pollMs: 1000 });
      const applied = await applyChargeKeys(admin.ctx, plan.merchant);
      paid("apply new charging keys", applied);
      await send(applied, admin.address);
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

      // ---- The subscriber tops up, someone else chips in (anyone may add the
      // account's token), and the new key charges the new period.
      const topUp = await deposit(subscriber.ctx, ref, testToken(), 4n * TUSD);
      paid("the owner adds funds", topUp);
      await send(topUp, protocol.accountAddress);
      view = await awaitAccount(provider, ref, 0, { until: (v) => balanceOf(v, testToken()) === 19n * TUSD, pollMs: 1000 });
      // What the provider earned sits in outputs tagged with receipts: it
      // gathers them into plain funds first.
      const sweep = await sweepReceipts(apiProvider.ctx);
      expect(sweep?.count).toBe(1);
      paid("gather received payments", sweep!.built);
      await send(sweep!.built, apiProvider.address);
      expect(await listReceipts(provider, apiProvider.address)).toEqual([]);
      const gift = await deposit(apiProvider.ctx, ref, testToken(), 1n * TUSD);
      paid("someone else adds funds", gift);
      await send(gift, protocol.accountAddress);
      view = await awaitAccount(provider, ref, 0, { until: (v) => balanceOf(v, testToken()) === 20n * TUSD, pollMs: 1000 });
      expect(view.allowances[0]).toEqual(row());
      found = await merchantSubscriptions(provider, [plan], 0);
      expect(found.subscriptions.length).toBe(1);
      const second = await charge(newCollector.ctx, plan, ref);
      paid("charge a subscription (account with two allowances)", second.built);
      await send(second.built, protocol.accountAddress);
      view = await awaitAccount(provider, ref, 0, { until: (v) => balanceOf(v, testToken()) === 10n * TUSD, pollMs: 1000 });
      expect(await tusdAt(treasury.address)).toBe(2n * plan.price);
      expect((await listReceipts(provider, treasury.address)).length).toBe(2);

      // ---- The subscriber cancels the subscription: the agent's budget stays.
      const cancel = await unsubscribe(subscriber.ctx, plan, ref);
      paid("cancel a subscription", cancel);
      await send(cancel, protocol.accountAddress);
      view = await awaitAccount(provider, ref, 0, { until: (v) => v.allowances.length === 1, pollMs: 1000 });
      expect(view.allowances[0]!.label).toBe("research-agent");
      await expect(charge(newCollector.ctx, plan, ref)).rejects.toMatchObject({ code: "ALLOWANCE_NOT_FOUND" });
      expect((await merchantSubscriptions(provider, [plan], 0)).subscriptions).toEqual([]);

      // ---- Withdraw part of the balance, then close: everything comes back.
      const out = await withdraw(subscriber.ctx, ref, testToken(), 4n * TUSD);
      paid("withdraw", out);
      await send(out, protocol.accountAddress);
      view = await awaitAccount(provider, ref, 0, { until: (v) => balanceOf(v, testToken()) === 6n * TUSD, pollMs: 1000 });
      const tusdBefore = await tusdAt(subscriber.address);
      const adaBefore = await lovelaceAt(subscriber.address);
      const closed = await closeAccount(subscriber.ctx, ref);
      expect(closed.balances[tokenUnit]).toBe(6n * TUSD);
      paid("close the account", closed.built);
      await send(closed.built, subscriber.address);
      expect((await tusdAt(subscriber.address)) - tusdBefore).toBe(6n * TUSD);
      // The account's ADA came back, minus the fee: nothing stays locked.
      expect((await lovelaceAt(subscriber.address)) - adaBefore).toBe(closed.lovelace - closed.built.fee);
      expect(await verifyAccount(provider, ref, 0)).toMatchObject({ ok: false, code: "WALLET_NOT_FOUND" });
      expect(await findAccounts(provider, subscriber.keyHash, 0)).toEqual([]);

      console.log(
        ["Fees on the devnet (ADA):", ...fees.map(([what, fee]) => `  ${(Number(fee) / 1e6).toFixed(3)}  ${what}`)].join("\n"),
      );
    },
  );
});
