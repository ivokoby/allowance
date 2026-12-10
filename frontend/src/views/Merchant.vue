<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { Plus, ShieldAlert, Zap } from 'lucide-vue-next'
import { allowance, type Subscription } from '@/services'
import { availableNow, periodEnd } from '@/lib/period'
import { chainMessage, formatIn, formatInterval, formatUnits, shortHash } from '@/lib/format'
import { useNow } from '@/lib/useNow'

const route = useRoute()
const now = useNow()
const merchants = allowance.merchants()
const own = computed(() => allowance.ownMerchant())
const merchant = computed(() => merchants.find((m) => m.id === route.params.merchantId) ?? own.value ?? merchants[0]!)
const mine = computed(() => own.value?.id === merchant.value.id)

const rows = computed(() =>
  allowance
    .subscriptions()
    .filter((s) => s.status === 'active' && allowance.plan(s.planId)?.merchantId === merchant.value.id)
    .map((s) => {
      const plan = allowance.plan(s.planId)!
      const t = Math.max(now.value, s.anchor)
      const due = availableNow({ anchor: s.anchor, interval: plan.interval, maxSpend: plan.price }, s.state, t)
      const chargeable = due < s.balance ? due : s.balance
      return { s, plan, chargeable, nextIn: periodEnd(s.anchor, plan.interval, t) - now.value }
    }),
)

const allSubs = computed(() => allowance.subscriptions().filter((s) => allowance.plan(s.planId)?.merchantId === merchant.value.id))
const stats = computed(() => ({
  active: rows.value.length,
  due: rows.value.reduce((a, r) => a + r.chargeable, 0n),
  collected: allSubs.value.flatMap((s) => s.charges).reduce((a, c) => a + c.amount, 0n),
  balance: rows.value.reduce((a, r) => a + r.s.balance, 0n),
}))

const busy = reactive<Record<string, boolean>>({})
const log = ref<{ ok: boolean; text: string }[]>([])
const say = (ok: boolean, text: string) => log.value.unshift({ ok, text })

async function charge(s: Subscription, amount: bigint) {
  busy[s.id] = true
  try {
    const c = await allowance.charge(s.id, amount)
    say(true, `Charged ${formatUnits(c.amount)} tUSD · tx ${shortHash(c.txHash)}`)
  } catch (e) {
    say(false, `Not charged: ${chainMessage(e)}`)
  } finally {
    busy[s.id] = false
  }
}

/** Ask for twice the price: the transaction is built, the on-chain rule refuses it. */
async function overcharge(s: Subscription, amount: bigint) {
  busy[s.id] = true
  try {
    await allowance.charge(s.id, amount)
    say(false, 'The chain accepted an overcharge. This should never happen.')
  } catch (e) {
    say(true, `Refused by the chain: asked for ${formatUnits(amount)} tUSD, over the limit. ${chainMessage(e)}`)
  } finally {
    busy[s.id] = false
  }
}

async function chargeAll() {
  for (const r of rows.value.filter((r) => r.chargeable > 0n)) await charge(r.s, r.chargeable)
}
</script>

<template>
  <div class="wrap page">
    <div class="page-head">
      <div>
        <p class="label"><i class="sq" style="background: var(--c-merchant)" />Merchant dashboard</p>
        <h1 class="h-lg"><span class="it">{{ merchant.name }}</span></h1>
        <p v-if="allowance.mode === 'chain'" class="c-dim who">{{ mine ? 'Your shop. Charges are signed by the connected wallet.' : 'What a shop sees: its subscribers and what it may charge now. You are viewing as a visitor; only this shop’s wallet can charge.' }}</p>
      </div>
      <div class="actions">
        <span class="label shops">Shops</span>
        <RouterLink v-for="m in merchants" :key="m.id" :to="`/merchant/${m.id}`" class="btn btn--ghost btn--sm" :class="{ on: m.id === merchant.id }">
          <i class="sq" :style="{ background: m.color }" />{{ m.name }}
        </RouterLink>
        <RouterLink v-if="!own" to="/merchant/new" class="btn btn--line btn--sm"><Plus :stroke-width="1.5" /> Open your shop</RouterLink>
      </div>
    </div>

    <div class="stats">
      <div class="stat"><span class="label">Active subscribers</span><div class="stat__num">{{ stats.active }}</div></div>
      <div class="stat"><span class="label">Chargeable now</span><div class="stat__num" :style="{ color: stats.due > 0n ? 'var(--c-queue)' : undefined }">{{ formatUnits(stats.due) }}<small>tUSD</small></div></div>
      <div class="stat"><span class="label">Collected</span><div class="stat__num">{{ formatUnits(stats.collected) }}<small>tUSD</small></div></div>
      <div class="stat"><span class="label">Held by subscribers</span><div class="stat__num">{{ formatUnits(stats.balance) }}<small>tUSD</small></div><div class="stat__aside">in their own wallets, not yours</div></div>
    </div>

    <section class="section">
      <div class="section-title">
        <h2 class="h-md">Subscribers</h2>
        <button class="btn btn--solid btn--sm" :disabled="stats.due === 0n" @click="chargeAll"><Zap :stroke-width="1.5" /> Charge everything due</button>
      </div>

      <div v-if="!rows.length" class="empty">
        <p>No active subscribers for {{ merchant.name }} yet.</p>
        <RouterLink :to="`/subscribe/${allowance.plans().find((p) => p.merchantId === merchant.id)?.id ?? ''}`" class="btn btn--line btn--sm">Subscribe with a test wallet</RouterLink>
      </div>

      <p v-if="rows.length" class="c-dim explain">
        <b>Charge</b> takes what is due this period. <b>Try to overcharge</b> asks for twice the price to show the on-chain rule refusing it; nothing is signed, so anyone can try it.
      </p>
      <table v-if="rows.length" class="table">
        <thead>
          <tr><th>Wallet</th><th>Plan</th><th class="num">Balance</th><th class="num">Due now</th><th>Next period</th><th /></tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.s.id">
            <td class="mono c-muted">{{ shortHash(r.s.walletAddress, 14, 6) }}</td>
            <td>{{ r.plan.title }} <span class="c-dim">· <span class="amt">{{ formatUnits(r.plan.price) }} tUSD</span> / {{ formatInterval(r.plan.interval) }}</span></td>
            <td class="num">{{ formatUnits(r.s.balance) }}</td>
            <td class="num" :style="{ color: r.chargeable > 0n ? 'var(--c-queue)' : 'var(--g2)' }">{{ formatUnits(r.chargeable) }}</td>
            <td class="c-dim">{{ formatIn(r.nextIn) }}</td>
            <td class="num acts">
              <button class="btn btn--line btn--sm" :disabled="busy[r.s.id] || r.chargeable === 0n" @click="charge(r.s, r.chargeable)">Charge</button>
              <button class="btn btn--ghost btn--sm" :disabled="busy[r.s.id]" title="Builds a charge of twice the price and asks the chain to check it. Nothing is signed." @click="overcharge(r.s, r.plan.price * 2n)">
                <ShieldAlert :stroke-width="1.5" /> Try to overcharge
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="section">
      <div class="section-title"><h2 class="h-md">Activity</h2><span class="label">this session</span></div>
      <p v-if="!log.length" class="c-dim">Charges and rejected attempts show up here.</p>
      <ul class="log">
        <li v-for="(l, i) in log" :key="i"><i class="sq" :style="{ background: l.ok ? 'var(--c-token)' : 'var(--c-warn)' }" /><span :class="l.ok ? '' : 'c-muted'">{{ l.text }}</span></li>
      </ul>
      <p class="note note--rule collector">
        In production a small collector service runs these charges on schedule with the merchant’s key. That key can only charge within each subscriber’s rules, so a leak is bounded to one period’s price per wallet.
      </p>
    </section>
  </div>
</template>

<style scoped>
.actions { flex-wrap: wrap; }
.actions .on { color: var(--fg); background: var(--active); }
.who { margin-top: 6px; font-size: 12px; max-width: 620px; }
.shops { margin-right: 4px; }
.explain { font-size: 12px; margin-bottom: 14px; max-width: 760px; }
.explain b { color: var(--g1); font-weight: 500; }
.acts { display: flex; gap: 4px; justify-content: flex-end; }
.log { display: grid; gap: 8px; }
.log li { display: flex; align-items: center; gap: 10px; }
.collector { margin-top: 24px; max-width: 680px; }
@media (max-width: 860px) {
  .table { display: block; overflow-x: auto; }
}
</style>
