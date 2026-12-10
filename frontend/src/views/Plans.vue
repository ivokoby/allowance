<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { ArrowRight, Bot, Plus } from 'lucide-vue-next'
import { allowance } from '@/services'
import { formatInterval, formatUnits } from '@/lib/format'

// Reading the subscriptions also reads the on-chain directory of shops.
allowance.subscriptions()

const shops = computed(() =>
  allowance
    .merchants()
    .map((m) => ({ m, plans: allowance.plans().filter((p) => p.merchantId === m.id) }))
    .filter((s) => s.plans.length),
)
</script>

<template>
  <div class="wrap page">
    <div class="page-head">
      <div>
        <p class="label"><i class="sq" style="background: var(--c-sub)" />Plans</p>
        <h1 class="h-lg">Pick a plan, <span class="it">keep your money</span></h1>
        <p class="c-dim lead">
          Every shop below listed itself on chain. Subscribing moves your deposit into a wallet only you control; the shop can take at most the price, once
          per period.
        </p>
      </div>
      <div class="actions">
        <RouterLink to="/merchant/new" class="btn btn--line btn--sm"><Plus :stroke-width="1.5" /> List your shop</RouterLink>
      </div>
    </div>

    <section v-for="s in shops" :key="s.m.id" class="section">
      <div class="section-title">
        <h2 class="h-md tagline"><i class="sq" :style="{ background: s.m.color }" />{{ s.m.name }}</h2>
        <span class="label">{{ s.m.featured ? 'Demo shop' : 'Listed on chain' }} · {{ s.plans.length }} plan{{ s.plans.length === 1 ? '' : 's' }}</span>
      </div>
      <ul class="plans">
        <li v-for="p in s.plans" :key="p.id">
          <RouterLink :to="`/subscribe/${p.id}`" class="plan">
            <span class="plan__title">
              <Bot v-if="p.persona === 'agent'" :size="14" :stroke-width="1.5" class="c-dim" />
              {{ p.title }}
            </span>
            <span class="c-dim plan__blurb">{{ p.blurb }}</span>
            <span class="plan__price"><span class="amt">{{ formatUnits(p.price) }} {{ p.token.symbol }}</span> <small>/ {{ formatInterval(p.interval) }}</small></span>
            <ArrowRight :size="16" :stroke-width="1.5" class="plan__go" />
          </RouterLink>
        </li>
      </ul>
    </section>

    <p v-if="allowance.sync.loading" class="c-dim">Reading the shops from the chain…</p>
  </div>
</template>

<style scoped>
.lead { margin-top: 10px; max-width: 620px; line-height: 1.6; }
.plans { border-top: 1px solid var(--line); }
.plan { display: grid; grid-template-columns: 220px 1fr auto 24px; align-items: center; gap: 24px; padding: 16px 0; border-bottom: 1px solid var(--line); transition: background-color 150ms var(--ease), padding 150ms var(--ease); }
.plan:hover { background: var(--active); padding-left: 12px; padding-right: 12px; }
.plan__title { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; }
.plan__blurb { font-size: 13px; }
.plan__price { font-size: 18px; letter-spacing: -0.02em; white-space: nowrap; }
.plan__price small { font-size: 12px; color: var(--g2); letter-spacing: 0; }
.plan__go { color: var(--g2); transition: color 150ms, transform 150ms var(--ease); }
.plan:hover .plan__go { color: var(--fg); transform: translateX(3px); }
@media (max-width: 860px) {
  .plan { grid-template-columns: 1fr auto; gap: 6px 16px; }
  .plan__blurb { grid-column: 1 / -1; order: 3; }
  .plan__go { display: none; }
}
</style>
