<script setup lang="ts">
/**
 * Spending for AI agents: the agent does not get a wallet, it gets a
 * permission on its owner's wallet. This page shows one such budget, what was
 * billed against it, the on-chain rule refusing a payment over it, and the agent
 * asking its owner for more.
 */
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { ArrowUpRight, BellRing, ShieldAlert } from 'lucide-vue-next'
import { allowance, ask, mode, type Verdict } from '@/services'
import PeriodMeter from '@/components/PeriodMeter.vue'
import PixelIcon from '@/components/PixelIcon.vue'
import ChainVerdict from '@/components/ChainVerdict.vue'
import { GLYPHS } from '@/lib/pixel'
import { availableNow, periodEnd, spentThisPeriod } from '@/lib/period'
import { formatCountdown, formatDateTime, formatInterval, formatUnits, shortHash } from '@/lib/format'
import { useNow } from '@/lib/useNow'
import { explorerTx, network } from '@/config'

const now = useNow()
const symbol = computed(() => allowance.token.symbol)
const loading = computed(() => mode.value === 'live' && !allowance.sync.ready)

/** The budget on screen: the visitor's own agent if they have one, else any on chain. */
const budget = computed(() => {
  const own = allowance.account()
  const account = own?.rows.some((r) => r.kind === 'agent') ? own : allowance.accounts().find((a) => a.rows.some((r) => r.kind === 'agent'))
  const row = account?.rows.find((r) => r.kind === 'agent')
  if (!account || !row) return null
  const t = Math.max(now.value, row.anchor)
  const p = { anchor: row.anchor, interval: row.interval, maxSpend: row.maxSpend }
  const end = periodEnd(row.anchor, row.interval, t)
  const bills = allowance.events().filter((e) => e.accountId === account.id && e.kind === 'charge' && e.label === row.label && e.period === end)
  return { account, row, spent: spentThisPeriod(p, row.state, t), left: availableNow(p, row.state, t), end, bills }
})

const verdict = ref<Verdict | null>(null)
const asking = ref(false)
const error = ref('')
async function overspend() {
  const b = budget.value
  if (!b) return
  asking.value = true
  verdict.value = null
  error.value = ''
  try {
    verdict.value = await allowance.attempt(b.row.id, 'over')
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'The transaction could not be built'
  } finally {
    asking.value = false
  }
}

/** The agent asks its owner for a bigger budget: a request the owner approves or denies. */
const asked = ref(false)
function askForMore() {
  const b = budget.value
  if (!b || !b.row.spenderKey) return
  ask(
    {
      from: b.row.title,
      label: b.row.label,
      title: b.row.title,
      spenderKey: b.row.spenderKey,
      recipient: b.row.recipient,
      maxSpend: b.row.maxSpend * 2n,
      interval: b.row.interval,
      reason: 'This period’s budget is almost used and three tasks are waiting.',
      replaces: b.row.label,
    },
    symbol.value,
  )
  asked.value = true
}

const fits = [
  { what: 'Model and search APIs, billed per call', cap: '50 / 7 days' },
  { what: 'Messaging: SMS and WhatsApp, billed per message', cap: '200 / 30 days' },
  { what: 'Compute: GPUs rented per job', cap: '500 / 7 days' },
]
</script>

<template>
  <div class="wrap page">
    <div class="page-head">
      <div>
        <p class="label"><i class="sq" style="background: var(--c-queue)" />AI agents</p>
        <h1 class="h-lg">Your agent spends from your wallet, <span class="it">up to a limit</span></h1>
        <p class="c-dim lead">Not another wallet for the agent to hold. A permission on yours: this much per period, only to this provider, revoked whenever you want.</p>
      </div>
      <div class="actions">
        <RouterLink to="/wallet" class="btn btn--line btn--sm">Give an agent a budget</RouterLink>
      </div>
    </div>

    <div v-if="loading" class="card big" aria-busy="true"><p class="big__num skeleton">00 of 50</p></div>

    <div v-else-if="!budget" class="card empty">
      <PixelIcon :pattern="GLYPHS.robot" :px="6" :gap="1" motion="scan" color="#eab308" />
      <p>No agent has a budget yet.</p>
      <RouterLink to="/wallet" class="btn btn--line btn--sm">Give an agent a budget</RouterLink>
    </div>

    <template v-else>
      <section class="card big">
        <div class="big__head">
          <span class="big__icon"><PixelIcon :pattern="GLYPHS.robot" :px="5" :gap="1" motion="scan" color="#eab308" /></span>
          <div>
            <h2 class="h-md">{{ budget.row.title }}</h2>
            <p class="c-dim">pays only {{ budget.row.payee }} · signs with key <code>{{ shortHash(budget.row.spenderKey ?? '', 8, 4) }}</code></p>
          </div>
          <span v-if="mode === 'sandbox'" class="badge badge--sim">Sandbox</span>
          <span v-else class="badge badge--live"><i class="sq pulse" style="background: var(--c-token)" />Live on {{ network.label }}</span>
        </div>

        <p class="big__num"><span class="amt">{{ formatUnits(budget.spent) }}</span> <small>of {{ formatUnits(budget.row.maxSpend) }} {{ symbol }} / {{ formatInterval(budget.row.interval) }}</small></p>
        <PeriodMeter :spent="budget.spent" :limit="budget.row.maxSpend" :cells="64" color="var(--c-queue)" />

        <dl class="facts">
          <div><dt>Left this period</dt><dd class="amt">{{ formatUnits(budget.left) }} {{ symbol }}</dd></div>
          <div><dt>Resets in</dt><dd>{{ formatCountdown(budget.end - now) }}</dd></div>
          <div><dt>Owner’s wallet</dt><dd>{{ formatUnits(budget.account.balance) }} {{ symbol }} <span class="c-dim">out of the agent’s reach beyond the budget</span></dd></div>
        </dl>
      </section>

      <div class="grid">
        <section>
          <div class="section-title"><h2 class="h-md">Billed this period</h2><span class="label">each line is a transaction</span></div>
          <p v-if="!budget.bills.length" class="c-dim">Nothing yet.</p>
          <ul class="bills">
            <li v-for="c in budget.bills" :key="c.id">
              <i class="sq" style="background: var(--c-mint)" />
              <span class="amt">{{ formatUnits(c.amount ?? 0n) }} {{ symbol }}</span>
              <span class="c-dim">{{ formatDateTime(c.at) }}</span>
              <a v-if="mode === 'live'" :href="explorerTx(c.txHash)" target="_blank" rel="noopener" class="link mono">{{ shortHash(c.txHash, 6, 4) }} <ArrowUpRight :size="12" :stroke-width="1.5" /></a>
              <span v-else class="c-dim mono">simulated</span>
            </li>
            <li v-if="verdict?.refused" class="bills__no">
              <i class="sq" style="background: var(--c-warn)" />
              <span>{{ formatUnits(verdict.asked) }} {{ symbol }}</span>
              <span>refused by the on-chain rule</span>
              <span class="mono">never landed</span>
            </li>
          </ul>

          <div class="try">
            <button class="btn btn--line btn--sm" :disabled="asking" @click="overspend"><ShieldAlert :stroke-width="1.5" /> Bill past the budget</button>
            <small class="c-dim">Builds the real payment and runs the contract on it. Nothing is signed.</small>
          </div>
          <div class="verdict-slot"><ChainVerdict :verdict="verdict" :busy="asking" :symbol="symbol" :error="error" /></div>
        </section>

        <section class="more">
          <div class="section-title"><h2 class="h-md">When it needs more, it asks</h2></div>
          <p class="c-muted">The agent cannot raise its own limit. It sends its owner a request; the owner sees exactly what would change and approves or denies it.</p>
          <div class="try">
            <button class="btn btn--line btn--sm" :disabled="asked" @click="askForMore"><BellRing :stroke-width="1.5" /> {{ asked ? 'Request sent' : `Simulate: ask for ${formatUnits(budget.row.maxSpend * 2n)} ${symbol}` }}</button>
            <RouterLink v-if="asked" to="/wallet#requests" class="link">Review it in the wallet</RouterLink>
          </div>

          <div class="how">
            <p class="label">Who does what</p>
            <ol>
              <li><span class="tagline"><i class="sq" style="background: var(--c-sub)" />Owner</span><span class="c-muted">sets the budget with one signature</span></li>
              <li><span class="tagline"><i class="sq" style="background: var(--c-queue)" />Agent</span><span class="c-muted">signs each payment with its own key</span></li>
              <li><span class="tagline"><i class="sq" style="background: var(--c-merchant)" />Provider</span><span class="c-muted">is the only address that can be paid</span></li>
              <li><span class="tagline"><i class="sq" style="background: var(--c-rule)" />Chain</span><span class="c-muted">refuses anything over the budget</span></li>
            </ol>
          </div>
        </section>
      </div>
    </template>

    <section class="section fits">
      <div>
        <p class="label">Where it fits</p>
        <ul class="uses">
          <li v-for="f in fits" :key="f.what"><span>{{ f.what }}</span><span class="amt">{{ f.cap }}</span></li>
        </ul>
      </div>
      <div>
        <p class="label">For builders</p>
        <pre class="codebox">// the agent (or its provider) bills usage against the budget
await chargeUsage(ctx, account, { label: 'research-agent' }, 12_000_000n)
// over the budget: the transaction is invalid, nothing moves</pre>
        <p class="c-dim why">An agent can loop, be tricked by a page, or leak its key. With a wallet of its own, any of these drains it. Here the worst case is one period’s budget, with one provider.</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.lead { margin-top: 10px; max-width: 620px; line-height: 1.6; }
.big { display: grid; gap: 18px; padding: 26px; }
.big__head { display: grid; grid-template-columns: auto 1fr auto; gap: 14px; align-items: center; }
.big__icon { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 8px; background: rgba(234, 179, 8, .09); border: 1px solid rgba(234, 179, 8, .22); }
.big__num { font-size: clamp(48px, 8vw, 88px); letter-spacing: -0.045em; line-height: 1; }
.big__num small { font-size: 15px; letter-spacing: 0; color: var(--g2); }
.facts { display: flex; flex-wrap: wrap; gap: 10px 40px; padding-top: 16px; border-top: 1px solid var(--line); }
.facts dt { font-size: 12px; color: var(--g2); }
.facts dd { margin-top: 2px; }
.empty.card { padding: 48px 24px; }
.grid { display: grid; grid-template-columns: 1.15fr 1fr; gap: 56px; align-items: start; padding: 36px 0; border-bottom: 1px solid var(--line); }
.bills { display: grid; border-top: 1px solid var(--line); }
.bills li { display: grid; grid-template-columns: 8px 110px 1fr auto; gap: 12px; align-items: center; padding: 11px 0; border-bottom: 1px solid var(--line); }
.bills__no { color: var(--c-warn); animation: shake 380ms var(--ease); }
@keyframes shake { 20% { transform: translateX(-5px); } 40% { transform: translateX(4px); } 60% { transform: translateX(-3px); } 80% { transform: translateX(2px); } }
.try { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-top: 18px; }
.verdict-slot { margin-top: 16px; }
.more { display: grid; gap: 6px; }
.how { margin-top: 28px; }
.how ol { margin-top: 10px; border-top: 1px solid var(--line); }
.how li { display: grid; grid-template-columns: 110px 1fr; gap: 16px; padding: 10px 0; border-bottom: 1px solid var(--line); }
.fits { display: grid; grid-template-columns: 1.15fr 1fr; gap: 56px; }
.uses { display: grid; margin-top: 10px; border-top: 1px solid var(--line); }
.uses li { display: flex; justify-content: space-between; gap: 16px; padding: 11px 0; border-bottom: 1px solid var(--line); }
.codebox { margin: 10px 0 14px; white-space: pre-wrap; word-break: normal; line-height: 1.6; }
.why { max-width: 520px; }
@media (max-width: 860px) {
  .big { padding: 20px; }
  .big__head { grid-template-columns: auto 1fr; }
  .big__head .badge { grid-column: 1 / -1; justify-self: start; }
  .grid, .fits { grid-template-columns: 1fr; gap: 36px; }
  .bills li { grid-template-columns: 8px 1fr auto; }
  .bills li > :nth-child(3) { grid-column: 2; grid-row: 2; font-size: 12px; }
  .how li { grid-template-columns: 1fr; gap: 2px; }
}
</style>
