/**
 * The live implementation of AllowanceService: everything on screen is read
 * from the chain and every action is a real transaction built with the
 * Allowance SDK (off-chain/), signed by the connected CIP-30 wallet.
 *
 * Reading takes one query: every account is a UTxO at the same script
 * address. The last good answer is kept in localStorage, so the screens paint
 * at once, before the transaction libraries (~6 MB with WASM) have loaded, and
 * stay filled when the indexer cannot be reached.
 */
import { reactive, ref, watch } from 'vue'
import type { AccountView, Allowance as SdkRow, Deployment, MerchantProfile, MerchantRef, NewAllowance, Plan as SdkPlan } from 'allowance-off-chain'
import { network } from '@/config'
import { createChain, type Chain } from '@/chain/provider'
import { useWallet } from '@/wallet/useWallet'
import { chainMessage, formatInterval, formatUnits, shortHash } from '@/lib/format'
import { notify, type NoticeHandle } from '@/lib/notify'
import { readLedger } from './ledger'
import type {
  Account,
  AgentGrant,
  AllowanceService,
  AttackKind,
  CloseResult,
  LedgerEvent,
  Merchant,
  NewPlan,
  Plan,
  Row,
  Token,
  TxResult,
  Verdict,
} from './types'

const sdk = () => import('allowance-off-chain')
type Sdk = Awaited<ReturnType<typeof sdk>>

const REFRESH_MS = 15_000
const SNAPSHOT_KEY = `allowance:snapshot:${network.name}:v3`
const AGENT_COLOR = '#eab308'

/** Accents for merchants found in the directory, picked by their key. */
const PALETTE = ['#22c55e', '#f59e0b', '#a855f7', '#ec4899', '#14b8a6', '#ef4444', '#06b6d4']
const merchantIdOf = (keyHash: string) => 'm-' + keyHash.slice(0, 10)

const bigintJson = {
  replacer: (_k: string, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v),
  reviver: (_k: string, v: unknown) => (typeof v === 'string' && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v),
}

interface Snapshot {
  accounts: AccountView[]
  profiles: MerchantProfile[]
  events: LedgerEvent[]
  at: number
}

function loadSnapshot(): Snapshot | null {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY)
    return raw ? (JSON.parse(raw, bigintJson.reviver) as Snapshot) : null
  } catch {
    return null
  }
}

const idOf = (view: Pick<AccountView, 'ref'>) => `${view.ref.seed.txHash}#${view.ref.seed.outputIndex}`
const titleOf = (label: string) => label.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase())

export function createChainService(dep: Deployment): AllowanceService {
  const token: Token = { symbol: dep.token.symbol, decimals: dep.token.decimals, unit: dep.token.policyId + dep.token.assetName }
  const tokenRef = { policyId: dep.token.policyId, assetName: dep.token.assetName }
  const exampleId = dep.accounts?.demo ? `${dep.accounts.demo.seed.txHash}#${dep.accounts.demo.seed.outputIndex}` : ''

  const merchants = reactive<Merchant[]>([])
  const plans = reactive<Plan[]>([])
  const merchantRefs = new Map<string, MerchantRef>()
  const sdkPlans = new Map<string, SdkPlan>()
  /** Settings policy by merchant id, known once the SDK has loaded (the deployment's is in the file). */
  const profiles: MerchantProfile[] = []

  function addMerchant(
    m: Merchant,
    mref: MerchantRef,
    list: { id: string; title: string; description: string; price: bigint; interval: number; suggestedPeriods: number }[],
  ) {
    if (merchantRefs.has(m.id)) return
    merchants.push(m)
    merchantRefs.set(m.id, mref)
    for (const p of list) {
      const id = m.featured ? p.id : `${m.id}.${p.id}`
      plans.push({ id, merchantId: m.id, title: p.title, blurb: p.description, token, price: p.price, interval: p.interval, suggestedPeriods: p.suggestedPeriods })
      sdkPlans.set(id, { id: p.id, merchant: mref, token: tokenRef, price: p.price, interval: p.interval })
    }
  }

  // The deployment's example transactions stay in the history however many charges follow.
  const pinned = Object.values(dep.transactions ?? {}).filter((h) => /^[0-9a-f]{64}$/.test(h))
  const depRef: MerchantRef = { keyHash: dep.merchant.keyHash, address: dep.merchant.address, settingsSeed: dep.merchant.settingsSeed }
  addMerchant(
    {
      id: 'northwind',
      name: dep.merchant.name,
      payoutAddress: dep.merchant.address,
      color: '#3b82f6',
      keyHash: dep.merchant.keyHash,
      settingsPolicy: dep.merchant.settingsPolicy,
      featured: true,
    },
    depRef,
    dep.plans.map((p) => ({ id: p.id, title: p.title, description: p.description ?? '', price: BigInt(p.price), interval: p.interval, suggestedPeriods: p.suggestedPeriods ?? 1 })),
  )

  function addProfile(profile: MerchantProfile, lib?: Sdk) {
    const { keyHash } = profile.merchant
    if (keyHash === dep.merchant.keyHash) return
    if (profile.token.policyId + profile.token.assetName !== token.unit) return // this app only shows its token
    if (!profiles.some((p) => p.merchant.keyHash === keyHash)) profiles.push(profile)
    const id = merchantIdOf(keyHash)
    const color = PALETTE[parseInt(keyHash.slice(0, 6), 16) % PALETTE.length]!
    addMerchant({ id, name: profile.name, payoutAddress: profile.merchant.address, color, keyHash }, profile.merchant, profile.plans)
    const known = merchants.find((m) => m.id === id)
    if (known && !known.settingsPolicy && lib) known.settingsPolicy = lib.deriveMerchant(profile.merchant, network.networkId).settingsPolicy
  }

  const accounts = reactive<Account[]>([])
  const events = ref<LedgerEvent[]>([])
  const sync = reactive({ loading: false, error: '', updatedAt: 0, ready: false })
  const costs = reactive({ accountLovelace: 2_500_000n, fee: 400_000n })
  const views = new Map<string, AccountView>()
  const pending = new Map<string, string>()
  const myKey = ref('')
  const wallet = useWallet()

  function toRow(accountId: string, r: SdkRow, index: number): Row {
    const base = {
      id: `${accountId}/${r.label}@${r.anchor}`,
      accountId,
      index,
      label: r.label,
      recipient: r.recipient,
      maxSpend: r.maxSpend,
      interval: r.interval,
      anchor: r.anchor,
      state: { period: r.period, accSpend: r.accSpend },
    }
    if (r.spender.kind === 'members') {
      const policy = r.spender.settingsPolicy
      const m = merchants.find((x) => x.settingsPolicy === policy) ?? merchants.find((x) => x.payoutAddress === r.recipient)
      const plan = m && plans.find((p) => p.merchantId === m.id && sdkPlans.get(p.id)?.id === r.label && p.price === r.maxSpend && p.interval === r.interval)
      return {
        ...base,
        kind: 'subscription',
        title: plan?.title ?? titleOf(r.label),
        payee: m?.name ?? shortHash(r.recipient, 12, 6),
        color: m?.color ?? '#737373',
        merchantId: m?.id,
        planId: plan?.id,
      }
    }
    const m = merchants.find((x) => x.payoutAddress === r.recipient)
    return {
      ...base,
      kind: 'agent',
      title: titleOf(r.label),
      payee: m?.name ?? shortHash(r.recipient, 12, 6),
      color: AGENT_COLOR,
      merchantId: m?.id,
      spenderKey: r.spender.hash,
    }
  }

  function toAccount(v: AccountView): Account {
    const id = idOf(v)
    return {
      id,
      owner: v.owner.hash,
      balance: v.balances[token.unit] ?? 0n,
      lovelace: v.lovelace,
      rows: v.allowances.map((r, i) => toRow(id, r, i)),
      example: id === exampleId,
      pending: pending.get(id),
    }
  }

  function show(list: AccountView[]) {
    views.clear()
    for (const v of list) views.set(idOf(v), v)
    accounts.splice(0, accounts.length, ...list.map(toAccount))
  }

  // What was read last time, before anything is fetched.
  const kept = loadSnapshot()
  if (kept) {
    for (const p of kept.profiles) addProfile(p)
    show(kept.accounts)
    events.value = kept.events
    sync.updatedAt = kept.at
    sync.ready = true
  }

  let ready: Promise<{ lib: Sdk; chain: Chain }> | null = null
  const load = () => (ready ??= Promise.all([sdk(), createChain()]).then(([lib, chain]) => ({ lib, chain })))

  const sdkPlan = (id: string): SdkPlan => {
    const p = sdkPlans.get(id)
    if (!p) throw new Error(`Unknown plan "${id}"`)
    return p
  }

  /** The connected wallet as payer and signer. */
  async function context() {
    const { lib, chain } = await load()
    return { lib, chain, ctx: { builder: chain.builder, payer: wallet.api() } }
  }

  let seen: Set<string> | null = kept ? new Set(kept.events.map((e) => e.id)) : null
  let reads = 0

  /** Tell the visitor what landed since the last read. */
  function announce(fresh: LedgerEvent[]) {
    const mine = service.account()?.id
    for (const e of fresh.slice(0, 3)) {
      if (e.kind !== 'charge' || e.amount === undefined) continue
      const row = accounts.find((a) => a.id === e.accountId)?.rows.find((r) => r.label === e.label)
      const who = row?.payee ?? merchants.find((m) => m.payoutAddress === e.recipient)?.name ?? 'A merchant'
      notify({
        kind: 'charge',
        title: `${who} charged ${formatUnits(e.amount)} ${token.symbol}`,
        body: `${row?.title ?? e.label}${e.accountId === mine ? '' : ' · another account'} · receipt on chain`,
        txHash: e.txHash,
        color: row?.color,
      })
    }
  }

  async function refresh() {
    if (sync.loading) return
    sync.loading = true
    try {
      const { lib, chain } = await load()
      const protocol = lib.protocolOf(network.networkId)
      for (const m of merchants) {
        const mref = merchantRefs.get(m.id)
        if (!m.settingsPolicy && mref) m.settingsPolicy = lib.deriveMerchant(mref, network.networkId).settingsPolicy
      }
      // The directory changes rarely: read it on the first pass and then every 5 minutes.
      if (reads++ % 20 === 0) {
        try {
          for (const e of await lib.readDirectory(chain.provider, network.networkId, { checkSettings: true })) addProfile(e.profile, lib)
        } catch {
          // The directory is optional: the deployment's merchant still works.
        }
      }
      const list = await lib.listAccounts(chain.provider, network.networkId)
      show(list)
      sync.error = ''
      sync.updatedAt = Date.now()
      sync.ready = true
      try {
        const next = await readLedger(lib, protocol, token.unit, pinned)
        if (seen) announce(next.filter((e) => !seen!.has(e.id)))
        seen = new Set(next.map((e) => e.id))
        events.value = next
      } catch {
        // History is a second query: the balances above are still current.
      }
      try {
        const example = list[0]
        if (example) costs.accountLovelace = lib.accountMinLovelace(protocol, { owner: example.owner, seed: example.ref.seed, allowances: example.allowances.slice(0, 1) }, [token.unit])
        localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ accounts: list, profiles, events: events.value.slice(0, 80), at: sync.updatedAt } satisfies Snapshot, bigintJson.replacer))
      } catch {
        // nothing to keep
      }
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
    setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, REFRESH_MS)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - sync.updatedAt > REFRESH_MS) void refresh()
    })
  }

  // The connected wallet's key: which account and which shop are its own.
  watch(
    () => wallet.state.wallet?.address,
    async (address) => {
      myKey.value = address ? (await sdk()).paymentKeyHash(address) : ''
    },
    { immediate: true },
  )

  /**
   * Sign and send what `build` returns, saying each step in one notification:
   * building, waiting for the signature, submitted, confirmed.
   */
  async function send<T extends { built: { sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string } }>(
    what: string,
    build: (c: Awaited<ReturnType<typeof context>>) => Promise<T>,
    done: (result: T) => string,
    accountId?: string,
  ): Promise<T & TxResult> {
    let note: NoticeHandle | undefined
    try {
      if (!wallet.connected.value) throw new Error('Connect a wallet first')
      note = notify({ kind: 'progress', title: what, body: 'Building the transaction…' })
      const c = await context()
      const result = await build(c)
      note.update({ body: 'Waiting for your signature in the wallet…' })
      await result.built.sign()
      note.update({ body: 'Sending it to the network…' })
      await result.built.submit()
      const txHash = result.built.txHash
      note.update({ body: 'Submitted. Waiting for the next block…', txHash })
      if (accountId) {
        pending.set(accountId, txHash)
        const a = accounts.find((x) => x.id === accountId)
        if (a) a.pending = txHash
      }
      const handle = note
      void c.lib
        .awaitTx(c.chain.provider, txHash, { timeoutMs: 300_000 })
        .then(
          () => handle.update({ kind: 'success', title: done(result), body: 'Confirmed on chain.' }),
          () => handle.update({ kind: 'info', body: 'Still not in a block. It may take a little longer.' }),
        )
        .then(async () => {
          if (accountId) pending.delete(accountId)
          await refresh()
          await wallet.refresh()
        })
      return { ...result, txHash }
    } catch (e) {
      const text = chainMessage(e)
      if (note) note.update({ kind: 'error', title: `${what}: not sent`, body: text })
      else notify({ kind: 'error', title: `${what}: not sent`, body: text })
      throw e
    }
  }

  /** The connected wallet's account and its on-chain view, or fail. */
  function mine() {
    const account = accounts.find((a) => a.owner === myKey.value)
    const view = account && views.get(account.id)
    if (!account || !view) throw new Error('This wallet has no Allowance account yet')
    return { account, view }
  }

  function rowOf(rowId: string) {
    for (const account of accounts) {
      const row = account.rows.find((r) => r.id === rowId)
      const view = views.get(account.id)
      if (row && view) return { account, row, view }
    }
    throw new Error('This allowance is no longer on chain')
  }

  const service: AllowanceService = {
    mode: 'live',
    token,
    sync,
    costs,
    refresh,
    merchants: () => merchants,
    plans: () => plans,
    plan(id) {
      start()
      return plans.find((p) => p.id === id)
    },
    accounts() {
      start()
      return accounts
    },
    account() {
      start()
      if (wallet.connected.value) return myKey.value ? accounts.find((a) => a.owner === myKey.value) : undefined
      return accounts.find((a) => a.example) ?? undefined
    },
    canSign: () => wallet.connected.value && !!myKey.value && accounts.some((a) => a.owner === myKey.value),
    events() {
      start()
      return events.value
    },
    ownMerchant: () => (myKey.value ? merchants.find((m) => m.keyHash === myKey.value) : undefined),

    async subscribe(planId, deposit) {
      const plan = plans.find((p) => p.id === planId)
      const existing = accounts.find((a) => a.owner === myKey.value)
      return send(
        `Subscribe to ${plan?.title ?? planId}`,
        ({ lib, ctx }) => lib.subscribe(ctx, sdkPlan(planId), { deposit: deposit > 0n ? deposit : undefined, account: existing ? views.get(existing.id)?.ref : undefined }),
        () => `Subscribed to ${plan?.title ?? planId}`,
        existing?.id,
      )
    },

    async grantAgent(grant: AgentGrant) {
      const entry: NewAllowance = {
        label: grant.label,
        spender: { kind: 'key', hash: grant.spenderKey },
        recipient: grant.recipient,
        token: tokenRef,
        maxSpend: grant.maxSpend,
        interval: grant.interval,
      }
      const existing = accounts.find((a) => a.owner === myKey.value)
      const what = `${titleOf(grant.label)}: ${formatUnits(grant.maxSpend)} ${token.symbol} / ${formatInterval(grant.interval)}`
      if (!existing) {
        return send(`Budget for ${what}`, async ({ lib, ctx }) => lib.openAccount(ctx, { token: tokenRef, deposit: grant.deposit, allowances: [entry] }), () => `Budget set for ${what}`)
      }
      const view = views.get(existing.id)!
      return send(
        `Budget for ${what}`,
        async ({ lib, ctx, chain }) => {
          const old = grant.replaces === undefined ? -1 : view.allowances.findIndex((r) => r.label === grant.replaces && r.spender.kind === 'key')
          if (old < 0) {
            return lib.addAllowances(ctx, view.ref, [entry], { deposit: grant.deposit ? { token: tokenRef, amount: grant.deposit } : undefined })
          }
          // A new budget for the same agent: the old row leaves and the new one starts, in one signature.
          const scripts = await lib.scriptsFor(ctx)
          const now = ctx.builder.timeAt(ctx.builder.slotAt(await lib.chainTime(chain.provider)))
          const fresh: SdkRow = { ...entry, anchor: now, period: 0, accSpend: 0n }
          const rows = [...view.allowances.filter((_, i) => i !== old), fresh]
          const parts = lib.manageParts({ scripts, view, rows, until: now + lib.GRANT_TTL_MS })
          return { built: await lib.buildTx(ctx, 'change the budget', parts) }
        },
        () => `Budget set for ${what}`,
        existing.id,
      )
    },

    async revoke(rowId) {
      const { account, row, view } = rowOf(rowId)
      return send(
        `${row.kind === 'agent' ? 'Revoke' : 'Cancel'} ${row.title}`,
        ({ lib, ctx }) => lib.removeAllowances(ctx, view.ref, [row.index]),
        () => `${row.title} ${row.kind === 'agent' ? 'revoked' : 'cancelled'}. ${row.payee} can no longer charge.`,
        account.id,
      )
    },

    async addFunds(amount) {
      const { account, view } = mine()
      return send(
        `Add ${formatUnits(amount)} ${token.symbol}`,
        async ({ lib, ctx }) => ({ built: await lib.deposit(ctx, view.ref, tokenRef, amount) }),
        () => `${formatUnits(amount)} ${token.symbol} added to your wallet`,
        account.id,
      )
    },

    async withdraw(amount) {
      const { account, view } = mine()
      return send(
        `Withdraw ${formatUnits(amount)} ${token.symbol}`,
        async ({ lib, ctx }) => ({ built: await lib.withdraw(ctx, view.ref, tokenRef, amount) }),
        () => `${formatUnits(amount)} ${token.symbol} back in your own wallet`,
        account.id,
      )
    },

    async close(): Promise<CloseResult> {
      const { account, view } = mine()
      const r = await send('Close the wallet', ({ lib, ctx }) => lib.closeAccount(ctx, view.ref), () => 'Wallet closed. Everything returned to you.', account.id)
      return { txHash: r.txHash, tokens: r.balances[token.unit] ?? 0n, lovelace: r.lovelace }
    },

    async faucet(amount) {
      return send(
        `Mint ${formatUnits(amount)} test ${token.symbol}`,
        async ({ lib, ctx }) => ({ built: await lib.mintTestTokens(ctx, amount) }),
        () => `${formatUnits(amount)} test ${token.symbol} minted`,
      )
    },

    async charge(rowId, amount) {
      const { account, row, view } = rowOf(rowId)
      const mref = row.merchantId ? merchantRefs.get(row.merchantId) : undefined
      const r = await send(
        `Charge ${row.title}`,
        async ({ lib, ctx }) => {
          if (row.kind === 'subscription' && row.planId && amount === undefined) return lib.charge(ctx, sdkPlan(row.planId), view.ref)
          return lib.chargeUsage(ctx, view.ref, { index: row.index }, amount ?? row.maxSpend, { merchant: mref })
        },
        (x) => `Charged ${formatUnits(x.amount)} ${token.symbol}`,
        account.id,
      )
      return { txHash: r.txHash, amount: r.amount }
    },

    async attempt(rowId, attack): Promise<Verdict> {
      const t0 = performance.now()
      const { row, view: known } = rowOf(rowId)
      const { lib, chain: c } = await load()
      const view = await lib.loadAccount(c.provider, known.ref, network.networkId)
      const index = view.allowances.findIndex((r) => r.label === row.label && r.anchor === row.anchor)
      const target = view.allowances[index]
      if (!target) throw new Error('This allowance is no longer on chain')
      const now = await lib.chainTime(c.provider)
      const slot = c.builder.network.slotConfig?.slotLength ?? 1000
      const window = lib.chargeWindow(target.anchor, target.interval, now, slot)
      if (!window) throw new Error('This period ends in a few seconds. Try again in a minute.')
      const allowed = lib.availableNow(target.anchor, target.interval, target.maxSpend, target, now)
      const balance = view.balances[token.unit] ?? 0n
      // Everything about the transaction is honest except the one thing being tried.
      const honest = allowed < balance ? allowed : balance
      // More than the limit, but never more than the wallet holds: only the rule may be what refuses it.
      const over = balance > allowed && balance < allowed + target.maxSpend ? balance : allowed + target.maxSpend
      const amounts: Record<AttackKind, bigint> = { over, twice: over, elsewhere: honest, stranger: honest, ada: honest, valid: honest }
      const asked = amounts[attack]
      if (asked > balance) throw new Error('This wallet holds too little to try that. Pick another allowance.')
      if (asked <= 0n) throw new Error('This period is already charged in full. Try the overcharge, or wait for the next period.')
      // Paid "as" whoever may charge, so nothing but the rule can say no. Nothing is signed.
      const payer = row.kind === 'subscription' ? (merchants.find((m) => m.id === row.merchantId)?.payoutAddress ?? target.recipient) : target.recipient
      const ctx = { builder: c.builder, payer }
      const honestSigner = target.spender.kind === 'key' ? target.spender.hash : lib.paymentKeyHash(payer)
      const mref = row.merchantId ? merchantRefs.get(row.merchantId) : undefined
      const settingsUtxo = target.spender.kind === 'members' && mref ? await lib.findSettingsUtxo(ctx, mref) : undefined
      const parts = lib.chargeParts({
        scripts: await lib.scriptsFor(ctx),
        view,
        index,
        amount: asked,
        state: lib.nextState(target.anchor, target.interval, target, now, asked),
        signers: [attack === 'stranger' ? view.owner.hash : honestSigner],
        settingsUtxo,
        validFrom: window.validFrom,
        validUntil: window.validUntil,
        payTo: attack === 'elsewhere' ? lib.protocolOf(network.networkId).referenceAddress : undefined,
        // Small enough to stay above the ledger's minimum for the output: only the rule may refuse it.
        lovelaceTaken: attack === 'ada' ? 100_000n : undefined,
      })
      const verdict = (refused: boolean, message: string): Verdict => ({ refused, attack, asked, allowed, message, ms: Math.round(performance.now() - t0) })
      try {
        await lib.buildTx(ctx, 'charge', parts)
        return verdict(false, attack === 'valid' ? 'Inside the limit, to the right address, with the right key. It would be accepted; it was not signed or sent.' : 'The rule accepted it. This should never happen.')
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e)
        if (!/on-chain rules rejected/i.test(text)) throw e
        return verdict(true, chainMessage(e))
      }
    },

    async createMerchant(name: string, list: NewPlan[]) {
      let profile: MerchantProfile | undefined
      const { txHash } = await send(
        `Open ${name.trim()}`,
        async ({ lib, ctx }) => {
          const taken: string[] = []
          const profilePlans = list.map((p) => {
            const id = lib.planIdFrom(p.title, taken)
            taken.push(id)
            return { id, title: p.title.trim(), description: p.description.trim(), price: p.price, interval: p.interval, suggestedPeriods: p.suggestedPeriods }
          })
          const launched = await lib.launchMerchant(ctx, { profile: { name: name.trim(), token: tokenRef, plans: profilePlans, publishedAt: Date.now() } })
          profile = launched.profile
          return launched
        },
        () => `${name.trim()} is open`,
      )
      addProfile(profile!, await sdk())
      myKey.value = profile!.merchant.keyHash
      return { merchant: merchants.find((m) => m.keyHash === profile!.merchant.keyHash)!, txHash }
    },
  }

  return service
}
