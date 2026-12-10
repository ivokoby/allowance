<script setup lang="ts">
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { Bot, ShieldAlert } from 'lucide-vue-next'
import { allowance } from '@/services'
import PeriodMeter from '@/components/PeriodMeter.vue'
import { availableNow, periodEnd, spentThisPeriod } from '@/lib/period'
import { chainMessage, formatIn, formatInterval, formatUnits, shortHash } from '@/lib/format'
import { useNow } from '@/lib/useNow'
import { network } from '@/config'

const now = useNow()
const explorer = network.name === 'mainnet' ? 'https://cardanoscan.io' : `https://${network.name}.cardanoscan.io`

const agentPlans = computed(() => allowance.plans().filter((p) => p.persona === 'agent'))
const budget = computed(() => {
  const s = allowance
    .subscriptions()
    .filter((x) => x.status === 'active' && agentPlans.value.some((p) => p.id === x.planId))
    .sort((a, b) => b.charges.length - a.charges.length || b.anchor - a.anchor)[0]
  if (!s) return null
  const plan = allowance.plan(s.planId)!
  const merchant = allowance.merchants().find((m) => m.id === plan.merchantId)!
  const t = Math.max(now.value, s.anchor)
  const spent = spentThisPeriod({ anchor: s.anchor, interval: plan.interval }, s.state, t)
  const left = availableNow({ anchor: s.anchor, interval: plan.interval, maxSpend: plan.price }, s.state, t)
  const end = periodEnd(s.anchor, plan.interval, t)
  const week = s.charges.filter((c) => c.at >= end - plan.interval)
  return { s, plan, merchant, spent, left, end, week }
})

const busy = ref(false)
const result = ref<{ ok: boolean; text: string } | null>(null)

async function overspend() {
  const b = budget.value
  if (!b) return
  busy.value = true
  result.value = null
  const ask = b.left + 10_000_000n
  try {
    await allowance.charge(b.s.id, ask)
    result.value = { ok: false, text: 'The chain accepted a charge over the budget. This should never happen.' }
  } catch (e) {
    result.value = { ok: true, text: `Asked for ${formatUnits(ask)} tUSD with ${formatUnits(b.left)} left. ${chainMessage(e)}` }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="wrap page">
    <div class="page-head">
      <div>
        <p class="label"><i class="sq" style="background: var(--c-queue)" />AI agents</p>
        <h1 class="h-lg">A budget your agent <span class="it">cannot exceed</span></h1>
        <p class="c-dim lead">For the owner of an AI agent: how much it spent this week, on what, and how much is left. Live from the chain.</p>
      </div>
    </div>

    <div class="grid">
      <section class="story">
        <p class="c-muted">
          An agent that pays for APIs on its own should not hold an open wallet. Its owner opens an Allowance to one provider instead: the provider bills the
          agent’s usage as it goes, and the chain stops every charge past the weekly budget. The owner can cancel at any time and gets the rest back.
        </p>
        <ol class="how">
          <li><span class="tagline"><i class="sq" style="background: var(--c-sub)" />Owner</span><span class="c-muted">deposits once and sets the weekly cap</span></li>
          <li><span class="tagline"><i class="sq" style="background: var(--c-queue)" />Agent</span><span class="c-muted">works; never touches the keys or the money</span></li>
          <li><span class="tagline"><i class="sq" style="background: var(--c-merchant)" />Provider</span><span class="c-muted">bills each task, only to its own address</span></li>
          <li><span class="tagline"><i class="sq" style="background: var(--c-rule)" />Chain</span><span class="c-muted"><code>token_period_limit</code> refuses anything over the cap</span></li>
        </ol>
        <div>
          <p class="label">Where it fits</p>
          <ul class="uses">
            <li><span>Research agent paying search and model APIs per call</span><span class="c-dim">50 / week</span></li>
            <li><span>Support bot sending SMS or WhatsApp messages</span><span class="c-dim">200 / month</span></li>
            <li><span>Shopping agent restocking office supplies</span><span class="c-dim">300 / month</span></li>
            <li><span>Marketing agent buying ads</span><span class="c-dim">100 / day</span></li>
            <li><span>Agent renting GPUs when a job needs them</span><span class="c-dim">500 / week</span></li>
          </ul>
        </div>
        <p class="c-dim">
          Why a cap: an agent can loop, be tricked by a malicious page, or leak its key. With an open wallet any of these drains it; here the worst case is one
          period’s cap with one provider, and the owner can cancel at once.
        </p>
        <div class="cta">
          <RouterLink v-if="agentPlans[0]" :to="`/subscribe/${agentPlans[0].id}`" class="btn btn--line btn--sm">Give an agent a budget</RouterLink>
          <span class="c-dim small">or run <code>just agent-demo</code>: an agent works through four tasks on preprod until the chain stops it.</span>
        </div>
      </section>

      <section class="live">
        <div v-if="!budget" class="empty">
          <Bot :size="20" :stroke-width="1.5" />
          <p>No agent budget on chain yet.</p>
          <RouterLink v-if="agentPlans[0]" :to="`/subscribe/${agentPlans[0].id}`" class="btn btn--line btn--sm">Give an agent a budget</RouterLink>
        </div>

        <template v-else>
          <div class="head">
            <span class="tagline"><i class="sq" :style="{ background: budget.merchant.color }" />{{ budget.merchant.name }} · {{ budget.plan.title }}</span>
            <span class="c-dim mono">{{ shortHash(budget.s.walletAddress, 14, 6) }}</span>
          </div>

          <div class="big">
            <span class="big__num amt">{{ formatUnits(budget.spent) }}</span>
            <span class="c-dim">of <span class="amt">{{ formatUnits(budget.plan.price) }} tUSD</span> this {{ formatInterval(budget.plan.interval) }}</span>
          </div>
          <PeriodMeter :spent="budget.spent" :limit="budget.plan.price" :cells="50" color="var(--c-queue)" />
          <dl class="facts">
            <div><dt>Left this period</dt><dd class="amt">{{ formatUnits(budget.left) }} tUSD</dd></div>
            <div><dt>Resets</dt><dd>{{ formatIn(budget.end - now) }}</dd></div>
            <div><dt>Still in the owner’s wallet</dt><dd class="amt">{{ formatUnits(budget.s.balance) }} tUSD</dd></div>
          </dl>

          <div>
            <p class="label">Usage billed this period</p>
            <p v-if="!budget.week.length" class="c-dim">Nothing yet.</p>
            <ul class="bills">
              <li v-for="c in budget.week" :key="c.txHash">
                <span class="amt">{{ formatUnits(c.amount) }} tUSD</span>
                <span class="c-dim">{{ new Date(c.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) }}</span>
                <a :href="`${explorer}/transaction/${c.txHash}`" target="_blank" rel="noopener" class="mono c-muted">{{ shortHash(c.txHash) }}</a>
              </li>
            </ul>
          </div>

          <div class="try">
            <button class="btn btn--line btn--sm" :disabled="busy" @click="overspend">
              <ShieldAlert :stroke-width="1.5" /> {{ busy ? 'Asking the chain…' : 'Bill 10 tUSD past the budget' }}
            </button>
            <small class="c-dim">Builds the provider’s charge and lets the on-chain rule decide. Nothing is signed.</small>
          </div>
          <p v-if="result" :class="result.ok ? 'ok' : 'err'">{{ result.ok ? 'Refused by the chain. ' : '' }}{{ result.text }}</p>
        </template>
      </section>
    </div>
  </div>
</template>

<style scoped>
.lead { margin-top: 10px; max-width: 620px; line-height: 1.6; }
.grid { display: grid; grid-template-columns: 1fr 1.15fr; gap: 64px; align-items: start; }
.story { display: grid; gap: 24px; }
.how li { display: grid; grid-template-columns: 120px 1fr; gap: 16px; padding: 10px 0; border-bottom: 1px solid var(--line); }
.how li:first-child { border-top: 1px solid var(--line); }
.uses { display: grid; margin-top: 10px; border-top: 1px solid var(--line); }
.uses li { display: flex; justify-content: space-between; gap: 16px; padding: 9px 0; border-bottom: 1px solid var(--line); font-size: 13px; }
.cta { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.small { font-size: 12px; }
.live { display: grid; gap: 24px; padding-left: 40px; border-left: 1px solid var(--line); }
.head { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.big { display: flex; align-items: baseline; gap: 12px; }
.big__num { font-size: 56px; letter-spacing: -0.045em; line-height: 1; }
.facts { display: grid; }
.facts div { display: flex; justify-content: space-between; gap: 16px; padding: 10px 0; border-bottom: 1px solid var(--line); }
.facts div:first-child { border-top: 1px solid var(--line); }
.facts dt { color: var(--g1); }
.bills { display: grid; gap: 8px; margin-top: 10px; }
.bills li { display: grid; grid-template-columns: 100px 1fr auto; gap: 12px; }
.try { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.ok { color: var(--c-token); font-size: 12px; }
@media (max-width: 860px) {
  .grid { grid-template-columns: 1fr; gap: 40px; }
  .live { padding-left: 0; border-left: 0; padding-top: 28px; border-top: 1px solid var(--line); }
  .how li { grid-template-columns: 1fr; gap: 4px; }
}
</style>
