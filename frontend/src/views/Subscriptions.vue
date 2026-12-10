<script setup lang="ts">
import { computed, reactive } from 'vue'
import { RouterLink } from 'vue-router'
import { ArrowRight, ExternalLink, Plus, X } from 'lucide-vue-next'
import { allowance, type Subscription } from '@/services'
import { availableNow, periodEnd, spentThisPeriod } from '@/lib/period'
import { ada, formatDate, formatIn, formatInterval, formatUnits, shortHash } from '@/lib/format'
import { useNow } from '@/lib/useNow'
import { explorerAddress } from '@/config'
import PeriodMeter from '@/components/PeriodMeter.vue'
import WalletButton from '@/components/WalletButton.vue'
import { useWallet } from '@/wallet/useWallet'

const wallet = useWallet()

const now = useNow()
const subs = computed(() => allowance.mine())
const active = computed(() => subs.value.filter((s) => s.status === 'active'))

const ui = reactive<Record<string, { panel: '' | 'topup' | 'cancel'; amount: string; busy: boolean; msg: string; err: string }>>({})
const st = (id: string) => (ui[id] ??= { panel: '', amount: '', busy: false, msg: '', err: '' })

function view(s: Subscription) {
  const plan = allowance.plan(s.planId)!
  const merchant = allowance.merchants().find((m) => m.id === plan.merchantId)!
  const p = { anchor: s.anchor, interval: plan.interval, maxSpend: plan.price }
  const t = Math.max(now.value, s.anchor)
  return {
    plan,
    merchant,
    spent: spentThisPeriod(p, s.state, t),
    available: availableNow(p, s.state, t),
    nextPeriodIn: periodEnd(s.anchor, plan.interval, t) - now.value,
    periodsLeft: plan.price > 0n ? Number(s.balance / plan.price) : 0,
  }
}

const totals = computed(() => {
  let balance = 0n
  let perMonth = 0
  let locked = 0n
  for (const s of active.value) {
    const plan = allowance.plan(s.planId)!
    balance += s.balance
    locked += s.lockedLovelace
    perMonth += (Number(plan.price) / 1e6) * ((30 * 86_400_000) / plan.interval)
  }
  return { balance, locked, perMonth }
})

function parseAmount(v: string): bigint {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) throw new Error('Enter an amount')
  return BigInt(Math.round(n * 1e6))
}

async function topUp(s: Subscription) {
  const u = st(s.id)
  u.busy = true
  u.err = ''
  try {
    await allowance.topUp(s.id, parseAmount(u.amount))
    u.panel = ''
    u.amount = ''
    u.msg = 'Topped up.'
  } catch (e) {
    u.err = e instanceof Error ? e.message : 'Top-up failed'
  } finally {
    u.busy = false
  }
}

async function cancel(s: Subscription) {
  const u = st(s.id)
  u.busy = true
  u.err = ''
  try {
    const r = await allowance.cancel(s.id)
    u.panel = ''
    u.msg = `Cancelled. ${formatUnits(r.tokens)} tUSD and ${ada(r.lovelace)} tADA returned to you.`
  } catch (e) {
    u.err = e instanceof Error ? e.message : 'Cancel failed'
  } finally {
    u.busy = false
  }
}
</script>

<template>
  <div class="wrap page">
    <div class="page-head">
      <div>
        <p class="label"><i class="sq" style="background: var(--c-sub)" />Subscriber</p>
        <h1 class="h-lg">My <span class="it">subscriptions</span></h1>
        <p class="c-dim lead">Every permission you gave: who may charge, how much per period, what they took. Top up or cancel any time; cancelling returns everything.</p>
      </div>
      <div class="actions">
        <RouterLink to="/plans" class="btn btn--solid btn--sm"><Plus :stroke-width="1.5" /> New subscription</RouterLink>
      </div>
    </div>

    <div class="stats">
      <div class="stat"><span class="label">Active</span><div class="stat__num">{{ active.length }}</div></div>
      <div class="stat"><span class="label">In your wallets</span><div class="stat__num">{{ formatUnits(totals.balance) }}<small>tUSD</small></div></div>
      <div class="stat"><span class="label">Committed per 30 days</span><div class="stat__num">{{ totals.perMonth.toLocaleString('en-US', { maximumFractionDigits: 2 }) }}<small>tUSD max</small></div></div>
      <div class="stat"><span class="label">Refundable deposits</span><div class="stat__num">{{ ada(totals.locked) }}<small>tADA</small></div><div class="stat__aside">returned when you cancel</div></div>
    </div>

    <div v-if="allowance.mode === 'chain' && !wallet.connected.value" class="empty">
      <p>Connect your wallet to see the permissions you gave and what each merchant charged.</p>
      <WalletButton />
      <RouterLink to="/plans" class="btn btn--ghost btn--sm">Or browse plans <ArrowRight :stroke-width="1.5" /></RouterLink>
    </div>
    <div v-else-if="!subs.length" class="empty">
      <p>No subscriptions from this wallet yet.</p>
      <RouterLink to="/plans" class="btn btn--line">Browse plans <ArrowRight :stroke-width="1.5" /></RouterLink>
    </div>

    <ul class="subs">
      <li v-for="s in subs" :key="s.id" class="sub" :class="{ off: s.status !== 'active' }">
        <template v-for="v in [view(s)]" :key="s.id">
          <div class="sub__head">
            <div>
              <span class="tagline"><i class="sq" :style="{ background: v.merchant.color }" />{{ v.merchant.name }}</span>
              <h2 class="h-md">{{ v.plan.title }}</h2>
            </div>
            <span class="price"><span class="amt">{{ formatUnits(v.plan.price) }} tUSD</span> <small>/ {{ formatInterval(v.plan.interval) }}</small></span>
          </div>

          <template v-if="s.status === 'active'">
            <div class="sub__meter">
              <div class="row">
                <span class="label">Charged this period</span>
                <span>{{ formatUnits(v.spent) }} <span class="c-dim">of {{ formatUnits(v.plan.price) }}</span></span>
              </div>
              <PeriodMeter :spent="v.spent" :limit="v.plan.price" :color="v.merchant.color" />
              <div class="row c-dim">
                <span>{{ v.available > 0n ? `${formatUnits(v.available)} tUSD can be charged now` : 'Nothing more can be charged this period' }}</span>
                <span>New period {{ formatIn(v.nextPeriodIn) }}</span>
              </div>
            </div>

            <dl class="sub__facts">
              <div><dt class="label">Balance</dt><dd>{{ formatUnits(s.balance) }} tUSD <span class="c-dim">· ≈ {{ v.periodsLeft }} period{{ v.periodsLeft === 1 ? '' : 's' }}</span></dd></div>
              <div><dt class="label">Since</dt><dd>{{ formatDate(s.anchor) }}</dd></div>
              <div>
                <dt class="label">Wallet</dt>
                <dd><a :href="explorerAddress(s.walletAddress)" target="_blank" rel="noopener" class="mono link">{{ shortHash(s.walletAddress, 14, 6) }} <ExternalLink :size="12" :stroke-width="1.5" /></a></dd>
              </div>
            </dl>

            <div class="sub__actions">
              <button class="btn btn--line btn--sm" @click="st(s.id).panel = st(s.id).panel === 'topup' ? '' : 'topup'">Top up</button>
              <button class="btn btn--danger btn--sm" @click="st(s.id).panel = st(s.id).panel === 'cancel' ? '' : 'cancel'">Cancel</button>
              <span v-if="st(s.id).msg" class="ok">{{ st(s.id).msg }}</span>
            </div>

            <form v-if="st(s.id).panel === 'topup'" class="panel" @submit.prevent="topUp(s)">
              <label class="field">
                <span>Amount (tUSD)</span>
                <input v-model="st(s.id).amount" class="input" inputmode="decimal" :placeholder="formatUnits(v.plan.price)" autofocus />
              </label>
              <button class="btn btn--solid btn--sm" :disabled="st(s.id).busy">{{ st(s.id).busy ? 'Signing…' : 'Sign top-up' }}</button>
              <button type="button" class="btn btn--ghost btn--sm" aria-label="Close" @click="st(s.id).panel = ''"><X :stroke-width="1.5" /></button>
            </form>

            <div v-if="st(s.id).panel === 'cancel'" class="panel panel--warn">
              <p>
                Closing the wallet returns <b>{{ formatUnits(s.balance) }} tUSD</b> and <b>{{ ada(s.lockedLovelace) }} tADA</b> of deposits to you.
                {{ v.merchant.name }} won’t be able to charge again.
              </p>
              <button class="btn btn--danger btn--sm" :disabled="st(s.id).busy" @click="cancel(s)">{{ st(s.id).busy ? 'Signing…' : 'Sign and cancel' }}</button>
            </div>
            <p v-if="st(s.id).err" class="err">{{ st(s.id).err }}</p>
          </template>

          <p v-else class="c-dim">Cancelled. <span v-if="st(s.id).msg">{{ st(s.id).msg }}</span></p>

          <details v-if="s.charges.length" class="history">
            <summary class="label">{{ s.charges.length }} charge{{ s.charges.length === 1 ? '' : 's' }}</summary>
            <table class="table">
              <tbody>
                <tr v-for="c in s.charges" :key="c.txHash">
                  <td>{{ formatDate(c.at) }} <span class="c-dim">{{ new Date(c.at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) }}</span></td>
                  <td class="mono c-dim">{{ shortHash(c.txHash) }}</td>
                  <td class="num">−{{ formatUnits(c.amount) }} tUSD</td>
                </tr>
              </tbody>
            </table>
          </details>
        </template>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.lead { margin-top: 10px; max-width: 620px; line-height: 1.6; }
.subs { margin-top: 8px; }
.sub { display: grid; gap: 20px; padding: 28px 0; border-bottom: 1px solid var(--line); }
.sub.off { opacity: .55; }
.sub__head { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
.sub__head .tagline { margin-bottom: 6px; color: var(--g1); }
.price { font-size: 20px; letter-spacing: -0.02em; }
.price small { font-size: 12px; color: var(--g2); letter-spacing: 0; }
.sub__meter { display: grid; gap: 8px; max-width: 640px; }
.row { display: flex; justify-content: space-between; gap: 12px; font-size: 12px; }
.sub__facts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; max-width: 760px; }
.sub__facts dd { margin-top: 4px; }
.link { display: inline-flex; align-items: center; gap: 6px; color: var(--g1); }
.link:hover { color: var(--fg); }
.sub__actions { display: flex; align-items: center; gap: 6px; }
.panel { display: flex; align-items: flex-end; gap: 12px; max-width: 640px; padding: 14px 0 0; border-top: 1px dashed var(--line2); }
.panel .field { flex: 1; }
.panel--warn { align-items: center; justify-content: space-between; color: var(--g1); }
.panel--warn b { color: var(--fg); font-weight: 500; }
.history summary { cursor: pointer; margin-bottom: 8px; }
.history .table { max-width: 640px; }
@media (max-width: 860px) {
  .sub__facts { grid-template-columns: 1fr; }
  .panel--warn { flex-direction: column; align-items: flex-start; }
}
</style>
