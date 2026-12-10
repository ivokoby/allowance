<script setup lang="ts">
/**
 * What a merchant sees: who gave it an allowance, what it may charge now,
 * when the collector charges next and every payment with its receipt. Anyone
 * may look (it is all public chain data) and anyone may try to overcharge.
 */
import { computed, reactive, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { Plus, ShieldAlert, Zap } from 'lucide-vue-next'
import { allowance, mode, type Row, type Verdict } from '@/services'
import { availableNow, periodEnd } from '@/lib/period'
import { formatAgo, formatCountdown, formatInterval, formatUnits, shortHash } from '@/lib/format'
import { useNow } from '@/lib/useNow'
import { deployment } from '@/chain/deployment'
import ActivityList from '@/components/ActivityList.vue'
import ChainVerdict from '@/components/ChainVerdict.vue'
import PixelIcon from '@/components/PixelIcon.vue'
import { GLYPHS } from '@/lib/pixel'

const route = useRoute()
const now = useNow()
const merchants = computed(() => allowance.merchants())
const own = computed(() => allowance.ownMerchant())
const merchant = computed(() => merchants.value.find((m) => m.id === route.params.merchantId) ?? own.value ?? merchants.value[0]!)
const mine = computed(() => mode.value === 'sandbox' || own.value?.id === merchant.value.id)
const symbol = computed(() => allowance.token.symbol)
const loading = computed(() => mode.value === 'live' && !allowance.sync.ready)

const rows = computed(() =>
  allowance
    .accounts()
    .flatMap((a) => a.rows.map((row) => ({ a, row })))
    .filter(({ row }) => row.recipient === merchant.value.payoutAddress)
    .map(({ a, row }) => {
      const t = Math.max(now.value, row.anchor)
      const left = availableNow({ anchor: row.anchor, interval: row.interval, maxSpend: row.maxSpend }, row.state, t)
      const end = periodEnd(row.anchor, row.interval, t)
      const funded = a.balance >= row.maxSpend
      const due = row.kind === 'subscription' && left === row.maxSpend && funded
      return { a, row, left, due, funded, chargeable: left < a.balance ? left : a.balance, nextIn: end - now.value, waiting: now.value - Math.max(end - row.interval, row.anchor) }
    }),
)

const payments = computed(() => allowance.events().filter((e) => e.kind === 'charge' && e.recipient === merchant.value.payoutAddress))

const stats = computed(() => ({
  active: rows.value.length,
  due: rows.value.filter((r) => r.due).reduce((n, r) => n + r.row.maxSpend, 0n),
  collected: payments.value.reduce((n, e) => n + (e.amount ?? 0n), 0n),
  held: [...new Map(rows.value.map((r) => [r.a.id, r.a.balance])).values()].reduce((n, b) => n + b, 0n),
}))

/** Is the automatic collector keeping up? Read from the chain: what is due and since when. */
const collector = computed(() => {
  const due = rows.value.filter((r) => r.due)
  const last = payments.value[0]
  const next = rows.value.filter((r) => r.row.kind === 'subscription' && !r.due && r.funded).sort((x, y) => x.nextIn - y.nextIn)[0]
  const lastText = last ? `Last charge ${formatAgo(last.at, now.value)}` : 'No charges yet'
  if (due.some((r) => r.waiting > 4 * 60_000)) return { color: 'var(--c-queue)', title: 'Collector is behind', text: `${due.length} charge${due.length === 1 ? '' : 's'} waiting. ${lastText}.`, next }
  if (due.length) return { color: 'var(--c-token)', title: 'Collector is charging', text: `${due.length} due right now. ${lastText}.`, next }
  return { color: 'var(--c-token)', title: mode.value === 'sandbox' ? 'Simulated collector running' : 'Collector is up to date', text: `Nothing is due. ${lastText}.`, next }
})

const busy = reactive<Record<string, boolean>>({})
async function charge(row: Row) {
  busy[row.id] = true
  try {
    await allowance.charge(row.id)
  } catch {
    // the notification already says why
  } finally {
    busy[row.id] = false
  }
}
async function chargeAll() {
  for (const r of rows.value.filter((r) => r.due)) await charge(r.row)
}

// Ask for more than the limit: the transaction is built for real and the contract refuses it.
const verdict = ref<Verdict | null>(null)
const asking = ref(false)
const attackError = ref('')
async function overcharge(row: Row) {
  asking.value = true
  verdict.value = null
  attackError.value = ''
  try {
    verdict.value = await allowance.attempt(row.id, 'over')
  } catch (e) {
    attackError.value = e instanceof Error ? e.message : 'The transaction could not be built'
  } finally {
    asking.value = false
  }
}

const keys = computed(() => (mode.value === 'live' && merchant.value.featured ? (deployment?.merchant.chargeKeys ?? []) : []))
const keyName = (hash: string) => (hash === merchant.value.keyHash ? 'the shop’s own key' : 'collector service')
</script>

<template>
  <div class="wrap page">
    <div class="page-head">
      <div>
        <p class="label"><i class="sq" style="background: var(--c-merchant)" />Merchant dashboard</p>
        <h1 class="h-lg"><span class="it">{{ merchant.name }}</span></h1>
        <p class="c-dim who">{{ mine ? 'Your shop.' : 'A public view: everything here is read from the chain. Only this shop’s keys can charge.' }}</p>
      </div>
      <div class="actions">
        <RouterLink v-for="m in merchants" :key="m.id" :to="`/merchant/${m.id}`" class="btn btn--ghost btn--sm" :class="{ on: m.id === merchant.id }">
          <i class="sq" :style="{ background: m.color }" />{{ m.name }}
        </RouterLink>
        <RouterLink v-if="!own || mode === 'sandbox'" to="/merchant/new" class="btn btn--line btn--sm"><Plus :stroke-width="1.5" /> Open your shop</RouterLink>
      </div>
    </div>

    <div class="card robot">
      <PixelIcon :pattern="GLYPHS.server" :px="5" :gap="1" motion="rain" :color="collector.color === 'var(--c-queue)' ? '#eab308' : '#22c55e'" />
      <div class="robot__text">
        <p class="robot__title"><i class="sq pulse" :style="{ background: collector.color }" />{{ collector.title }}</p>
        <p class="c-dim">{{ collector.text }}</p>
      </div>
      <div v-if="collector.next" class="robot__next">
        <span class="label">Next charge</span>
        <span class="robot__clock">{{ formatCountdown(collector.next.nextIn) }}</span>
        <span class="c-dim">{{ collector.next.row.title }}</span>
      </div>
    </div>

    <div class="stats" :class="{ loading }">
      <div class="stat"><span class="label">Active allowances</span><div class="stat__num">{{ stats.active }}</div></div>
      <div class="stat"><span class="label">Due now</span><div class="stat__num" :style="{ color: stats.due > 0n ? 'var(--c-queue)' : undefined }">{{ formatUnits(stats.due) }}<small>{{ symbol }}</small></div></div>
      <div class="stat"><span class="label">Collected</span><div class="stat__num amt">{{ formatUnits(stats.collected) }}<small>{{ symbol }}</small></div><div class="stat__aside">{{ payments.length === 1 ? '1 payment with a receipt' : `last ${payments.length} payments, each with a receipt` }}</div></div>
      <div class="stat"><span class="label">Held by subscribers</span><div class="stat__num">{{ formatUnits(stats.held) }}<small>{{ symbol }}</small></div><div class="stat__aside">in their own wallets, not yours</div></div>
    </div>

    <section class="section">
      <div class="section-title">
        <h2 class="h-md">Who pays this shop</h2>
        <button v-if="mine" class="btn btn--solid btn--sm" :disabled="stats.due === 0n" @click="chargeAll"><Zap :stroke-width="1.5" /> Charge everything due</button>
      </div>

      <div v-if="!rows.length && !loading" class="empty">
        <p>No one pays {{ merchant.name }} yet.</p>
        <RouterLink :to="`/subscribe/${allowance.plans().find((p) => p.merchantId === merchant.id)?.id ?? ''}`" class="btn btn--line btn--sm">Subscribe to one of its plans</RouterLink>
      </div>

      <table v-if="rows.length" class="table table--stack">
        <thead>
          <tr><th>Wallet</th><th>Allowance</th><th class="num">Balance</th><th>This period</th><th /></tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.row.id">
            <td data-label="Wallet" class="mono c-muted">{{ r.a.owner === 'sandbox' ? 'sandbox wallet' : shortHash(r.a.id, 8, 0) }}</td>
            <td data-label="Allowance">{{ r.row.title }} <span class="c-dim">· <span class="amt">{{ formatUnits(r.row.maxSpend) }} {{ symbol }}</span> / {{ formatInterval(r.row.interval) }}</span></td>
            <td data-label="Balance" class="num" :class="{ warn: !r.funded }">{{ formatUnits(r.a.balance) }}</td>
            <td data-label="This period">
              <span v-if="r.due" class="due"><i class="sq pulse" style="background: var(--c-queue)" /> Due now</span>
              <span v-else-if="!r.funded && r.row.kind === 'subscription'" class="warn">Balance too low</span>
              <span v-else-if="r.row.kind === 'agent'" class="c-dim">{{ formatUnits(r.left) }} left · resets in {{ formatCountdown(r.nextIn) }}</span>
              <span v-else class="c-dim">Charged · next in {{ formatCountdown(r.nextIn) }}</span>
            </td>
            <td class="num acts">
              <button v-if="mine && r.row.kind === 'subscription'" class="btn btn--line btn--sm" :disabled="busy[r.row.id] || !r.due" @click="charge(r.row)">Charge</button>
              <button class="btn btn--ghost btn--sm" :disabled="asking" title="Builds a charge over the limit and runs the contract on it. Nothing is signed." @click="overcharge(r.row)">
                <ShieldAlert :stroke-width="1.5" /> Try to overcharge
              </button>
            </td>
          </tr>
        </tbody>
      </table>

      <div class="verdict-slot">
        <ChainVerdict :verdict="verdict" :busy="asking" :symbol="symbol" :error="attackError" />
      </div>
    </section>

    <section class="section">
      <ActivityList :events="payments" side="payee" :file="`allowance-payments-${merchant.id}.csv`" empty="Payments show up here, each with the allowance and the period it paid for.">
        <template #title><h2 class="h-md">Payments <span class="c-dim sub">· each carries an on-chain receipt: wallet, allowance, period</span></h2></template>
      </ActivityList>
    </section>

    <section class="section keys">
      <div>
        <h2 class="h-md">Who can charge for this shop</h2>
        <p class="c-dim">
          The collector signs with a key that can do one thing: charge each wallet inside its own limit, paying this shop’s address. If that key leaks, the
          worst case is one period charged on schedule, and it is replaced with one transaction.
        </p>
      </div>
      <ul v-if="keys.length" class="keylist">
        <li v-for="k in keys" :key="k"><i class="sq" style="background: var(--c-merchant)" /><span>{{ keyName(k) }}</span><code class="c-dim">{{ shortHash(k, 10, 6) }}</code></li>
      </ul>
      <p class="note note--rule">
        Run the collector yourself (<code>just collector</code>) or add a hosted collector’s key to this list. A hosted collector is a service: it is paid
        for the work, and it can never move a wallet’s funds anywhere but to you.
      </p>
    </section>
  </div>
</template>

<style scoped>
.actions { flex-wrap: wrap; }
.actions .on { color: var(--fg); background: var(--active); }
.who { margin-top: 6px; font-size: 12px; max-width: 620px; }
.robot { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 18px; padding: 18px 22px; margin-bottom: 20px; }
.robot__title { display: flex; align-items: center; gap: 8px; font-weight: 500; }
.robot__next { display: grid; justify-items: end; gap: 0; }
.robot__clock { font-size: 28px; letter-spacing: -0.03em; line-height: 1.1; font-family: var(--mono); }
.stats.loading { opacity: .35; }
.due { display: inline-flex; align-items: center; gap: 6px; color: var(--c-queue); }
.warn { color: var(--c-warn); }
.acts { white-space: nowrap; }
.acts .btn + .btn { margin-left: 4px; }
.verdict-slot { margin-top: 18px; max-width: 720px; }
.sub { font-weight: 400; font-size: 12px; }
.keys { display: grid; gap: 16px; max-width: 760px; }
.keys > div { display: grid; gap: 6px; }
.keylist { display: grid; border-top: 1px solid var(--line); }
.keylist li { display: grid; grid-template-columns: 8px 180px 1fr; gap: 12px; align-items: center; padding: 10px 0; border-bottom: 1px solid var(--line); }
@media (max-width: 860px) {
  .robot { grid-template-columns: auto 1fr; }
  .robot__next { grid-column: 1 / -1; justify-items: start; padding-top: 12px; border-top: 1px solid var(--line); }
  .acts { white-space: normal; }
  .keylist li { grid-template-columns: 8px 1fr; }
  .keylist code { grid-column: 2; }
}
</style>
