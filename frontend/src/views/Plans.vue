<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { ArrowRight, Check, Plus } from 'lucide-vue-next'
import PixelIcon from '@/components/PixelIcon.vue'
import { allowance, mode } from '@/services'
import { formatInterval, formatUnits } from '@/lib/format'

// Reading the account also starts the first read of the chain (the shops' directory with it).
const mine = computed(() => new Set((allowance.account()?.rows ?? []).filter(() => allowance.canSign()).map((r) => r.planId)))

const shops = computed(() =>
  allowance
    .merchants()
    .map((m) => ({ m, plans: allowance.plans().filter((p) => p.merchantId === m.id) }))
    .filter((s) => s.plans.length),
)
const loading = computed(() => mode.value === 'live' && !allowance.sync.ready)
</script>

<template>
  <div class="wrap page">
    <div class="page-head">
      <div>
        <p class="label"><i class="sq" style="background: var(--c-sub)" />Plans</p>
        <h1 class="h-lg">Pick a plan, <span class="it">keep your money</span></h1>
        <p class="c-dim lead">Your deposit goes into a wallet only you control. The shop can take the price once per period, and nothing else.</p>
      </div>
      <div class="actions">
        <RouterLink to="/merchant/new" class="btn btn--line btn--sm"><Plus :stroke-width="1.5" /> List your shop</RouterLink>
      </div>
    </div>

    <section v-for="s in shops" :key="s.m.id" class="shop">
      <div class="shop__head">
        <span class="shop__icon" :style="{ '--accent': s.m.color }"><PixelIcon :seed="s.m.name" :size="5" :px="4" :gap="1" motion="shimmer" :color="s.m.color" /></span>
        <h2 class="h-md">{{ s.m.name }}</h2>
        <span v-if="mode === 'sandbox'" class="badge badge--sim">Sandbox shop</span>
        <span v-else-if="s.m.featured" class="badge badge--live">Demo shop · on chain</span>
        <span v-else class="badge">Listed itself on chain</span>
        <RouterLink :to="`/merchant/${s.m.id}`" class="link shop__link">Its dashboard <ArrowRight :size="12" :stroke-width="1.5" /></RouterLink>
      </div>
      <ul class="cards">
        <li v-for="p in s.plans" :key="p.id">
          <RouterLink :to="`/subscribe/${p.id}`" class="card plan">
            <span class="plan__title">{{ p.title }}</span>
            <span class="c-dim plan__blurb">{{ p.blurb }}</span>
            <span class="plan__price"><span class="amt">{{ formatUnits(p.price) }} {{ p.token.symbol }}</span> <small>/ {{ formatInterval(p.interval) }}</small></span>
            <span v-if="mine.has(p.id)" class="plan__go plan__go--on"><Check :size="13" :stroke-width="2" /> In this wallet</span>
            <span v-else class="plan__go">Subscribe <ArrowRight :size="13" :stroke-width="1.5" /></span>
          </RouterLink>
        </li>
      </ul>
    </section>

    <ul v-if="loading" class="cards" aria-busy="true">
      <li v-for="i in 3" :key="i" class="card plan"><span class="skeleton">Plan title</span><span class="skeleton">What it includes</span><span class="plan__price skeleton">00 tUSD</span></li>
    </ul>
  </div>
</template>

<style scoped>
.lead { margin-top: 10px; max-width: 560px; line-height: 1.6; }
.shop { padding: 8px 0 36px; }
.shop__head { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; flex-wrap: wrap; }
.shop__icon { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 8px; background: color-mix(in srgb, var(--accent) 9%, transparent); border: 1px solid color-mix(in srgb, var(--accent) 22%, transparent); }
.shop__link { margin-left: auto; font-size: 12px; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; }
.cards li { display: grid; }
.plan { display: grid; gap: 6px; align-content: start; padding: 20px; transition: border-color 200ms, transform 200ms var(--ease); }
a.plan:hover { border-color: var(--line2); transform: translateY(-2px); }
.plan__title { font-weight: 500; font-size: 15px; letter-spacing: -0.01em; }
.plan__blurb { min-height: 40px; }
.plan__price { font-size: 26px; letter-spacing: -0.03em; margin-top: 10px; }
.plan__price small { font-size: 12px; color: var(--g2); letter-spacing: 0; }
.plan__go { display: inline-flex; align-items: center; gap: 6px; margin-top: 12px; padding-top: 14px; border-top: 1px solid var(--line); color: var(--g1); font-size: 12px; transition: color 150ms; }
a.plan:hover .plan__go { color: var(--fg); }
.plan__go--on { color: var(--c-token); }
@media (max-width: 860px) {
  .shop__link { margin-left: 0; }
}
</style>
