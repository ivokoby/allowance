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
import type { Deployment, Plan as SdkPlan, SubscriptionRef, SubscriptionView } from 'allowance-off-chain'
import { network } from '@/config'
import { createChain, koiosPost, type Chain } from '@/chain/provider'
import { useWallet } from '@/wallet/useWallet'
import type { AllowanceService, CancelResult, Charge, Merchant, Plan, Subscription, Token } from './types'

const sdk = () => import('allowance-off-chain')
type Sdk = Awaited<ReturnType<typeof sdk>>

/** Each of the three rules is registered as a stake credential: 2 ADA deposit each, refunded on cancel. */
const RULE_DEPOSITS = 3n * 2_000_000n
/** The wallet UTxO's ADA (WALLET_LOVELACE in the SDK). */
const WALLET_LOVELACE = 3_000_000n
const REFRESH_MS = 30_000
const CHARGES_KEY = `allowance:charges:${network.name}:v1`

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

export function createChainService(dep: Deployment): AllowanceService {
  const token: Token = { symbol: dep.token.symbol, decimals: dep.token.decimals, unit: dep.token.policyId + dep.token.assetName }
  const merchant: Merchant = { id: 'northwind', name: dep.merchant.name, payoutAddress: dep.merchant.address, color: '#3b82f6' }
  const plans: Plan[] = dep.plans.map((p) => ({
    id: p.id,
    merchantId: merchant.id,
    title: p.title,
    blurb: p.description ?? '',
    token,
    price: BigInt(p.price),
    interval: p.interval,
    suggestedPeriods: p.suggestedPeriods ?? 1,
    persona: p.id === 'agent' ? 'agent' : 'subscriber',
  }))

  const subs = reactive<Subscription[]>([])
  const sync = reactive({ loading: false, error: '', updatedAt: 0 })
  const myKey = ref('')
  const views = new Map<string, SubscriptionView>()
  const refs = new Map<string, SubscriptionRef>()
  const chargeCache = loadCache()
  const wallet = useWallet()

  let ready: Promise<{ lib: Sdk; chain: Chain }> | null = null
  const load = () => (ready ??= Promise.all([sdk(), createChain()]).then(([lib, chain]) => ({ lib, chain })))
  const sdkPlan = (lib: Sdk, id: string): SdkPlan => lib.planOf(dep, id)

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
  async function chargesOf(lib: Sdk, chain: Chain, walletAddress: string): Promise<Charge[]> {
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
      // How much of the plan's token each one paid to the merchant.
      const paid = new Map<string, bigint>()
      if (chain.kind === 'koios') {
        type Out = { payment_addr?: { bech32?: string }; asset_list?: { policy_id: string; asset_name: string; quantity: string }[] }
        const infos = await koiosPost<{ tx_hash: string; outputs: Out[] }[]>('tx_info', {
          _tx_hashes: unknown.map((t) => t.hash),
          _inputs: false, _metadata: false, _assets: true, _withdrawals: false, _certs: false, _scripts: false, _bytecode: false,
        })
        for (const info of infos) {
          let sum = 0n
          for (const o of info.outputs) {
            if (o.payment_addr?.bech32 !== merchant.payoutAddress) continue
            for (const a of o.asset_list ?? []) if (a.policy_id + a.asset_name === token.unit) sum += BigInt(a.quantity)
          }
          paid.set(info.tx_hash, sum)
        }
      } else {
        for (const t of unknown) {
          const outputs = await chain.provider.fetchUTxOs(t.hash)
          paid.set(
            t.hash,
            outputs.filter((u) => u.output.address === merchant.payoutAddress).reduce((sum, u) => sum + lib.quantityOf(u, token.unit), 0n),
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
      const notices = await lib.listNotices(chain.provider, dep.merchant, network.networkId, { planIds: plans.map((p) => p.id) })
      const rows = await pool(notices, 4, async (n) => {
        const plan = sdkPlan(lib, n.ref.planId)
        const v = await lib.verifySubscription(chain.provider, plan, n.ref, network.networkId)
        if (!v.ok && v.code === 'RULES_MODIFIED') return null // not a subscription this app vouches for
        const id = idOf(n.ref)
        refs.set(id, n.ref)
        const walletAddress = v.ok ? v.view.scripts.walletAddress : v.scripts.walletAddress
        if (v.ok) views.set(id, v.view)
        else views.delete(id)
        const sub: Subscription = {
          id,
          planId: n.ref.planId,
          admin: n.ref.admin,
          walletAddress,
          anchor: n.ref.anchor,
          balance: v.ok ? v.view.balance : 0n,
          lockedLovelace: (v.ok ? v.view.lovelace : WALLET_LOVELACE) + RULE_DEPOSITS,
          state: v.ok ? v.view.state : { period: 0, accSpend: 0n },
          charges: v.ok ? await chargesOf(lib, chain, walletAddress).catch(() => []) : (subs.find((s) => s.id === id)?.charges ?? []),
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
    watch(
      () => wallet.state.wallet?.address,
      async (address) => {
        myKey.value = address ? (await sdk()).paymentKeyHash(address) : ''
      },
      { immediate: true },
    )
  }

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
    merchants: () => [merchant],
    plans: () => plans,
    plan: (id) => plans.find((p) => p.id === id),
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
      const r = await lib.subscribe(ctx, sdkPlan(lib, planId), deposit)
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
      const txHash = await signAndSubmit(await lib.topUp(ctx, sdkPlan(lib, sub.planId), r, amount))
      sub.balance += amount
      sub.pending = txHash
      followUp(lib, chain, txHash, sub.walletAddress)
    },

    async charge(id, amount) {
      const { ref: r, sub } = need(id)
      if (amount > (plans.find((p) => p.id === sub.planId)?.price ?? 0n)) {
        // Build it anyway so the on-chain rule is the one that says no. Nothing
        // is signed, so it works without a wallet too (paid "as" the merchant).
        const { lib, chain } = await load()
        const payer = wallet.connected.value ? wallet.api() : merchant.payoutAddress
        await lib.tryCharge({ builder: chain.builder, payer }, sdkPlan(lib, sub.planId), r, amount)
        throw new Error('The transaction was built and the on-chain rule accepted it, which should never happen')
      }
      const { lib, chain, ctx } = await context()
      const plan = sdkPlan(lib, sub.planId)
      const result = await lib.charge(ctx, plan, r)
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
      const result = await lib.cancel(ctx, sdkPlan(lib, sub.planId), r)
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
