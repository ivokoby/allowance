/**
 * On-chain implementation of AllowanceService. Every action builds a real
 * transaction with the Allowance SDK (off-chain/), has the connected CIP-30
 * wallet sign it, and submits it. Subscriptions are read back from the chain:
 * found through the notices at the merchant's address, then verified by
 * re-deriving their scripts, exactly as the merchant's collector does.
 *
 * The SDK and MeshJS (~6 MB with WASM) load on first use, so the landing page
 * stays light.
 */
import { reactive, ref, watch } from 'vue'
import type { Deployment, MerchantProfile, MerchantRef, Plan as SdkPlan, SubscriptionRef, SubscriptionView } from 'allowance-off-chain'
import { network } from '@/config'
import { createChain, koiosPost, type Chain } from '@/chain/provider'
import { useWallet } from '@/wallet/useWallet'
import { availableNow } from '@/lib/period'
import type { AllowanceService, CancelResult, Charge, Merchant, NewPlan, Plan, Subscription, Token } from './types'

const sdk = () => import('allowance-off-chain')
type Sdk = Awaited<ReturnType<typeof sdk>>

/** Each of the three rules is registered as a stake credential: 2 ADA deposit each, refunded on cancel. */
const RULE_DEPOSITS = 3n * 2_000_000n
/** The wallet UTxO's ADA (WALLET_LOVELACE in the SDK). */
const WALLET_LOVELACE = 3_000_000n
const REFRESH_MS = 30_000
const CHARGES_KEY = `allowance:charges:${network.name}:v2`

const idOf = (ref: SubscriptionRef) => `${ref.seed.txHash}#${ref.seed.outputIndex}`

/** Charges found in a wallet's history, by tx hash (immutable once on chain). */
type ChargeCache = Record<string, { at: number; amount: string } | null>

function loadCache(): ChargeCache {
  try {
    return JSON.parse(localStorage.getItem(CHARGES_KEY) ?? '{}') as ChargeCache
  } catch {
    return {}
  }
}

/** Runs `fn` over `items`, at most `limit` at a time (public APIs rate-limit). */
async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i]!)
      }
    }),
  )
  return out
}

/** Accents for merchants found in the directory, picked by their key. */
const PALETTE = ['#22c55e', '#f59e0b', '#a855f7', '#ec4899', '#14b8a6', '#ef4444', '#eab308', '#06b6d4']

/** Merchant ids in the UI: the deployment's keeps its name, others a short key prefix. */
const merchantIdOf = (keyHash: string) => 'm-' + keyHash.slice(0, 10)

export function createChainService(dep: Deployment): AllowanceService {
  const token: Token = { symbol: dep.token.symbol, decimals: dep.token.decimals, unit: dep.token.policyId + dep.token.assetName }

  // Merchants and plans: the deployment's merchant first, then every merchant
  // that listed itself in the on-chain directory.
  const merchants = reactive<Merchant[]>([])
  const plans = reactive<Plan[]>([])
  const merchantRefs = new Map<string, MerchantRef>()
  const sdkPlans = new Map<string, SdkPlan>()

  function addMerchant(m: Merchant, ref: MerchantRef, list: { id: string; title: string; description: string; price: bigint; interval: number; suggestedPeriods: number }[]) {
    if (merchantRefs.has(m.id)) return
    merchants.push(m)
    merchantRefs.set(m.id, ref)
    for (const p of list) {
      const id = m.featured ? p.id : `${m.id}.${p.id}`
      plans.push({
        id,
        merchantId: m.id,
        title: p.title,
        blurb: p.description,
        token,
        price: p.price,
        interval: p.interval,
        suggestedPeriods: p.suggestedPeriods,
        persona: m.featured && p.id === 'agent' ? 'agent' : 'subscriber',
      })
      sdkPlans.set(id, { id: p.id, merchant: ref, token: { policyId: dep.token.policyId, assetName: dep.token.assetName }, price: p.price, interval: p.interval })
    }
  }

  const depRef: MerchantRef = { keyHash: dep.merchant.keyHash, address: dep.merchant.address, settingsSeed: dep.merchant.settingsSeed }
  addMerchant(
    { id: 'northwind', name: dep.merchant.name, payoutAddress: dep.merchant.address, color: '#3b82f6', keyHash: dep.merchant.keyHash, featured: true },
    depRef,
    dep.plans.map((p) => ({ id: p.id, title: p.title, description: p.description ?? '', price: BigInt(p.price), interval: p.interval, suggestedPeriods: p.suggestedPeriods ?? 1 })),
  )

  function addProfile(profile: MerchantProfile) {
    const { keyHash } = profile.merchant
    if (keyHash === dep.merchant.keyHash) return
    if (profile.token.policyId + profile.token.assetName !== token.unit) return // this app only shows its token
    const color = PALETTE[parseInt(keyHash.slice(0, 6), 16) % PALETTE.length]!
    addMerchant({ id: merchantIdOf(keyHash), name: profile.name, payoutAddress: profile.merchant.address, color, keyHash }, profile.merchant, profile.plans)
  }

  const subs = reactive<Subscription[]>([])
  const sync = reactive({ loading: false, error: '', updatedAt: 0 })
  const myKey = ref('')
  const views = new Map<string, SubscriptionView>()
  const refs = new Map<string, SubscriptionRef>()
  const chargeCache = loadCache()
  const wallet = useWallet()

  let ready: Promise<{ lib: Sdk; chain: Chain }> | null = null
  const load = () => (ready ??= Promise.all([sdk(), createChain()]).then(([lib, chain]) => ({ lib, chain })))
  const sdkPlan = (id: string): SdkPlan => {
    const p = sdkPlans.get(id)
    if (!p) throw new Error(`Unknown plan "${id}"`)
    return p
  }
  const merchantOfPlan = (planId: string) => merchants.find((m) => m.id === plans.find((p) => p.id === planId)?.merchantId)!

  /** The connected wallet as payer and signer. */
  async function context() {
    const { lib, chain } = await load()
    return { lib, chain, ctx: { builder: chain.builder, payer: wallet.api() } }
  }

  async function signAndSubmit(built: { sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string }) {
    await built.sign()
    await built.submit()
    return built.txHash
  }

  /** Charges in a subscription wallet's history: transactions that paid the merchant in the plan's token. */
  async function chargesOf(lib: Sdk, chain: Chain, walletAddress: string, payoutAddress: string): Promise<Charge[]> {
    // Every transaction that touched the wallet, with its time.
    const txs: { hash: string; at: number }[] =
      chain.kind === 'koios'
        ? (await koiosPost<{ tx_hash: string; block_time: number }[]>('address_txs', { _addresses: [walletAddress] })).map((t) => ({
            hash: t.tx_hash,
            at: t.block_time * 1000,
          }))
        : (await chain.provider.fetchAddressTxs(walletAddress)).map((t) => ({ hash: t.hash, at: chain.builder.timeAt(Number(t.slot)) }))

    const unknown = txs.filter((t) => chargeCache[t.hash] === undefined)
    if (unknown.length) {
      // How much of the plan's token each one took from the wallet and paid to
      // the merchant. (The merchant's own tokens may also flow to its change
      // output, so what reaches the merchant alone overstates a charge.)
      const paid = new Map<string, bigint>()
      if (chain.kind === 'koios') {
        type Io = { payment_addr?: { bech32?: string }; asset_list?: { policy_id: string; asset_name: string; quantity: string }[] }
        const infos = await koiosPost<{ tx_hash: string; inputs: Io[]; outputs: Io[] }[]>('tx_info', {
          _tx_hashes: unknown.map((t) => t.hash),
          _inputs: true, _metadata: false, _assets: true, _withdrawals: false, _certs: false, _scripts: false, _bytecode: false,
        })
        const sum = (list: Io[], address: string) =>
          list
            .filter((x) => x.payment_addr?.bech32 === address)
            .flatMap((x) => x.asset_list ?? [])
            .filter((a) => a.policy_id + a.asset_name === token.unit)
            .reduce((s, a) => s + BigInt(a.quantity), 0n)
        for (const info of infos) {
          const fromWallet = sum(info.inputs, walletAddress) - sum(info.outputs, walletAddress)
          const toMerchant = sum(info.outputs, payoutAddress) - sum(info.inputs, payoutAddress)
          paid.set(info.tx_hash, fromWallet > 0n && toMerchant > 0n ? (fromWallet < toMerchant ? fromWallet : toMerchant) : 0n)
        }
      } else {
        for (const t of unknown) {
          const outputs = await chain.provider.fetchUTxOs(t.hash)
          paid.set(
            t.hash,
            outputs.filter((u) => u.output.address === payoutAddress).reduce((sum, u) => sum + lib.quantityOf(u, token.unit), 0n),
          )
        }
      }
      for (const t of unknown) {
        const amount = paid.get(t.hash)
        if (amount === undefined) continue // not indexed yet: ask again next time
        chargeCache[t.hash] = amount > 0n ? { at: t.at, amount: amount.toString() } : null
      }
      localStorage.setItem(CHARGES_KEY, JSON.stringify(chargeCache))
    }

    return txs
      .flatMap((t) => {
        const hit = chargeCache[t.hash]
        return hit ? [{ at: hit.at, amount: BigInt(hit.amount), txHash: t.hash }] : []
      })
      .sort((a, b) => b.at - a.at)
  }

  async function refresh() {
    if (sync.loading) return
    sync.loading = true
    try {
      const { lib, chain } = await load()
      // Merchants that listed themselves since the last read.
      try {
        for (const e of await lib.readDirectory(chain.provider, network.networkId, { checkSettings: true })) addProfile(e.profile)
      } catch {
        // The directory is optional: the deployment's merchant still works.
      }
      // Every merchant's notices, tagged with this app's plan id.
      const found = (
        await pool([...merchantRefs.entries()], 2, async ([merchantId, mref]) => {
          const own = plans.filter((p) => p.merchantId === merchantId)
          const byChainId = new Map(own.map((p) => [sdkPlans.get(p.id)!.id, p.id]))
          const notices = await lib.listNotices(chain.provider, mref, network.networkId, { planIds: [...byChainId.keys()] })
          return notices.map((n) => ({ ref: n.ref, planId: byChainId.get(n.ref.planId)!, payout: mref.address }))
        })
      ).flat()
      const rows = await pool(found, 4, async (n) => {
        const plan = sdkPlan(n.planId)
        const v = await lib.verifySubscription(chain.provider, plan, n.ref, network.networkId)
        if (!v.ok && v.code === 'RULES_MODIFIED') return null // not a subscription this app vouches for
        const id = idOf(n.ref)
        refs.set(id, n.ref)
        const walletAddress = v.ok ? v.view.scripts.walletAddress : v.scripts.walletAddress
        if (v.ok) views.set(id, v.view)
        else views.delete(id)
        const sub: Subscription = {
          id,
          planId: n.planId,
          admin: n.ref.admin,
          walletAddress,
          anchor: n.ref.anchor,
          balance: v.ok ? v.view.balance : 0n,
          lockedLovelace: (v.ok ? v.view.lovelace : WALLET_LOVELACE) + RULE_DEPOSITS,
          state: v.ok ? v.view.state : { period: 0, accSpend: 0n },
          charges: v.ok ? await chargesOf(lib, chain, walletAddress, n.payout).catch(() => []) : (subs.find((s) => s.id === id)?.charges ?? []),
          status: v.ok ? 'active' : 'cancelled',
        }
        return sub
      })
      const list = rows.filter((s): s is Subscription => s !== null).sort((a, b) => b.anchor - a.anchor)
      // Keep transactions this browser just submitted that the indexer does not show yet.
      const pending = subs.filter((s) => s.pending && !list.some((x) => x.id === s.id))
      subs.splice(0, subs.length, ...pending, ...list)
      sync.error = ''
      sync.updatedAt = Date.now()
    } catch (e) {
      sync.error = e instanceof Error ? e.message : 'Could not read the chain'
    } finally {
      sync.loading = false
    }
  }

  let started = false
  function start() {
    if (started) return
    started = true
    void refresh()
    setInterval(() => void refresh(), REFRESH_MS)
  }

  // The connected wallet's key: which subscriptions and which shop are its own.
  watch(
    () => wallet.state.wallet?.address,
    async (address) => {
      myKey.value = address ? (await sdk()).paymentKeyHash(address) : ''
    },
    { immediate: true },
  )

  /** Re-read the chain once the transaction is in a block, and the wallet's balance too. */
  function followUp(lib: Sdk, chain: Chain, txHash: string, address?: string) {
    void lib
      .awaitTx(chain.provider, txHash, { address, timeoutMs: 300_000 })
      .catch(() => undefined)
      .then(async () => {
        await refresh()
        await wallet.refresh()
      })
  }

  function need(id: string) {
    const r = refs.get(id)
    const s = subs.find((x) => x.id === id)
    if (!r || !s) throw new Error('Subscription not found')
    if (s.status !== 'active') throw new Error('This subscription is cancelled')
    return { ref: r, sub: s }
  }

  return {
    mode: 'chain',
    lockedLovelace: WALLET_LOVELACE + RULE_DEPOSITS,
    sync,
    refresh,
    merchants: () => merchants,
    plans: () => plans,
    plan(id) {
      const found = plans.find((p) => p.id === id)
      if (!found && id) start() // maybe a merchant from the directory: read it
      return found
    },
    ownMerchant: () => (myKey.value ? merchants.find((m) => m.keyHash === myKey.value) : undefined),

    async createMerchant(name: string, list: NewPlan[]) {
      const { lib, chain, ctx } = await context()
      const taken: string[] = []
      const profilePlans = list.map((p) => {
        const id = lib.planIdFrom(p.title, taken)
        taken.push(id)
        return { id, title: p.title.trim(), description: p.description.trim(), price: p.price, interval: p.interval, suggestedPeriods: p.suggestedPeriods }
      })
      const { built, profile } = await lib.launchMerchant(ctx, {
        profile: { name: name.trim(), token: { policyId: dep.token.policyId, assetName: dep.token.assetName }, plans: profilePlans, publishedAt: Date.now() },
      })
      const txHash = await signAndSubmit(built)
      addProfile(profile!)
      const merchant = merchants.find((m) => m.keyHash === profile!.merchant.keyHash)!
      myKey.value = profile!.merchant.keyHash
      followUp(lib, chain, txHash)
      return { merchant, txHash }
    },
    subscriptions() {
      start()
      return subs
    },
    mine() {
      start()
      return myKey.value ? subs.filter((s) => s.admin === myKey.value) : []
    },

    async subscribe(planId, deposit) {
      const { lib, chain, ctx } = await context()
      const r = await lib.subscribe(ctx, sdkPlan(planId), deposit)
      const txHash = await signAndSubmit(r.built)
      const sub: Subscription = {
        id: idOf(r.ref),
        planId,
        admin: r.ref.admin,
        walletAddress: r.scripts.walletAddress,
        anchor: r.ref.anchor,
        balance: deposit,
        lockedLovelace: WALLET_LOVELACE + RULE_DEPOSITS,
        state: { period: 0, accSpend: 0n },
        charges: [],
        status: 'active',
        pending: txHash,
      }
      refs.set(sub.id, r.ref)
      subs.unshift(sub)
      followUp(lib, chain, txHash, r.scripts.walletAddress)
      return sub
    },

    async topUp(id, amount) {
      const { ref: r, sub } = need(id)
      const { lib, chain, ctx } = await context()
      const txHash = await signAndSubmit(await lib.topUp(ctx, sdkPlan(sub.planId), r, amount))
      sub.balance += amount
      sub.pending = txHash
      followUp(lib, chain, txHash, sub.walletAddress)
    },

    async charge(id, amount) {
      const { ref: r, sub } = need(id)
      const price = plans.find((p) => p.id === sub.planId)?.price ?? 0n
      const left = availableNow({ anchor: sub.anchor, interval: sdkPlan(sub.planId).interval, maxSpend: price }, sub.state, Date.now())
      if (amount > left) {
        // Build it anyway so the on-chain rule is the one that says no. Nothing
        // is signed, so it works without a wallet too (paid "as" the merchant).
        const { lib, chain } = await load()
        const payer = wallet.connected.value ? wallet.api() : merchantOfPlan(sub.planId).payoutAddress
        await lib.tryCharge({ builder: chain.builder, payer }, sdkPlan(sub.planId), r, amount)
        throw new Error('The transaction was built and the on-chain rule accepted it, which should never happen')
      }
      const owner = merchantOfPlan(sub.planId)
      if (!wallet.connected.value) throw new Error(`Connect ${owner.name}'s wallet to charge`)
      if (myKey.value && owner.keyHash && myKey.value !== owner.keyHash) {
        throw new Error(`Only ${owner.name}'s wallet can charge this subscription; the connected wallet is not it`)
      }
      const { lib, chain, ctx } = await context()
      const plan = sdkPlan(sub.planId)
      // A full period's price, or part of it (metered use, like an agent's API calls).
      const result = amount < price ? await lib.chargeUsage(ctx, plan, r, amount) : await lib.charge(ctx, plan, r)
      const txHash = await signAndSubmit(result.built)
      const c: Charge = { at: Date.now(), amount: result.amount, txHash }
      sub.balance -= result.amount
      sub.state = result.state
      sub.charges.unshift(c)
      sub.pending = txHash
      followUp(lib, chain, txHash, sub.walletAddress)
      return c
    },

    async cancel(id): Promise<CancelResult> {
      const { ref: r, sub } = need(id)
      const { lib, chain, ctx } = await context()
      const result = await lib.cancel(ctx, sdkPlan(sub.planId), r)
      const txHash = await signAndSubmit(result.built)
      sub.status = 'cancelled'
      sub.pending = txHash
      followUp(lib, chain, txHash)
      return { tokens: result.tokens, lovelace: result.lovelace + RULE_DEPOSITS, txHash }
    },

    async faucet(amount) {
      const { lib, chain, ctx } = await context()
      const txHash = await signAndSubmit(await lib.mintTestTokens(ctx, amount))
      followUp(lib, chain, txHash)
      return txHash
    },
  }
}
