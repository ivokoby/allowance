<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { ArrowRight, Bot } from 'lucide-vue-next'
import PixelWaves from '@/components/PixelWaves.vue'
import FlowDiagram from '@/components/FlowDiagram.vue'
import ScrambleText from '@/components/ScrambleText.vue'
import { allowance } from '@/services'
import { formatInterval, formatUnits } from '@/lib/format'

// Featured merchants only: shops from the on-chain directory are listed under Merchant.
const plans = allowance.plans().filter((p) => allowance.merchants().find((m) => m.id === p.merchantId)?.featured !== false)
const merchant = (id: string) => allowance.merchants().find((m) => m.id === id)!

const steps = [
  { n: '01', color: 'var(--c-sub)', title: 'Deposit', body: 'Into a wallet only you control.' },
  { n: '02', color: 'var(--c-merchant)', title: 'Get charged', body: 'Up to the price, once per period.' },
  { n: '03', color: 'var(--c-token)', title: 'Cancel', body: 'One signature. Everything comes back.' },
]
</script>

<template>
  <section class="hero">
    <PixelWaves class="hero__waves" />
    <div class="wrap hero__in">
      <h1 class="hero__title"><ScrambleText text="Allowance" :delay="250" :stagger="85" /></h1>
      <p class="hero__sub" v-reveal="700">Recurring payments on Cardano.</p>
      <p class="hero__lede" v-reveal="780">
        Subscribe with stablecoins that stay in a wallet you own. The merchant can only charge the agreed price, once per period, and you cancel whenever you want.
      </p>
      <div class="hero__cta" v-reveal="850">
        <RouterLink to="/plans" class="btn btn--solid btn--lg">Browse plans <ArrowRight :stroke-width="1.5" /></RouterLink>
        <RouterLink to="/merchant/new" class="btn btn--ghost btn--lg">Open your shop</RouterLink>
      </div>
    </div>
  </section>

  <section id="flow" class="sec">
    <div class="wrap">
      <p class="label"><ScrambleText text="How it works" :stagger="35" /></p>
      <h2 class="h-lg">One wallet. <span class="muted">Many allowances.</span></h2>
      <div class="flow-wrap" v-reveal><FlowDiagram /></div>
      <ol class="steps">
        <li v-for="(s, i) in steps" :key="s.n" v-reveal="i * 90" class="step">
          <span class="step__n mono" :style="{ color: s.color }">{{ s.n }}</span>
          <h3 class="h-md">{{ s.title }}</h3>
          <p class="c-dim">{{ s.body }}</p>
        </li>
      </ol>
    </div>
  </section>

  <section id="plans" class="sec">
    <div class="wrap">
      <p class="label"><ScrambleText text="Plans" :stagger="35" /></p>
      <h2 class="h-lg">Try one on <span class="muted">preprod.</span></h2>
      <p class="c-dim plans-lead">Demo plans from Northwind Studio. <RouterLink to="/plans" class="more">See every shop and plan <ArrowRight :size="12" :stroke-width="1.5" /></RouterLink></p>
      <ul class="plans">
        <li v-for="p in plans" :key="p.id">
          <RouterLink :to="`/subscribe/${p.id}`" class="plan">
            <span class="tagline c-muted"><i class="sq" :style="{ background: merchant(p.merchantId).color }" />{{ merchant(p.merchantId).name }}</span>
            <span class="plan__title">
              <Bot v-if="p.persona === 'agent'" :size="14" :stroke-width="1.5" class="c-dim" />
              {{ p.title }}
            </span>
            <span class="plan__price"><span class="amt">{{ formatUnits(p.price) }} {{ p.token.symbol }}</span> <small>/ {{ formatInterval(p.interval) }}</small></span>
            <ArrowRight :size="16" :stroke-width="1.5" class="plan__go" />
          </RouterLink>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.hero { position: relative; overflow: hidden; min-height: 100vh; display: flex; align-items: flex-end; margin-top: calc(var(--nav-h) * -1); padding-top: var(--nav-h); }
.hero__waves { inset: 0; }
.hero__in { position: relative; padding-top: 64px; padding-bottom: 72px; }
.hero__title {
  font-family: var(--serif); font-style: italic; font-weight: 400;
  font-size: clamp(76px, 13vw, 184px); line-height: .9; letter-spacing: -0.02em;
  margin-left: -0.04em;
}
.hero__lede { margin-top: 14px; max-width: 520px; font-size: 15px; line-height: 1.6; color: var(--g2); text-wrap: pretty; }
.hero__sub { margin-top: 18px; font-size: clamp(18px, 1.7vw, 24px); letter-spacing: -0.02em; color: var(--g1); }
.hero__cta { display: flex; gap: 8px; margin-top: 32px; flex-wrap: wrap; }

.sec { padding: 120px 0; border-top: 1px solid var(--line); scroll-margin-top: var(--nav-h); }
.sec .label { margin-bottom: 14px; font-family: var(--mono); font-size: 11px; text-transform: uppercase; letter-spacing: .06em; }
.sec .h-lg { margin-bottom: 48px; }

.flow-wrap { padding: 8px 0 56px; }

.steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-top: 1px solid var(--line); }
.step { display: grid; gap: 6px; align-content: start; padding: 22px 28px 0 0; }
.step + .step { padding-left: 28px; border-left: 1px solid var(--line); }
.step__n { font-size: 11px; margin-bottom: 12px; }

.plans-lead { margin: -32px 0 24px; }
.more { display: inline-flex; align-items: center; gap: 4px; color: var(--g1); }
.more:hover { color: var(--fg); }
.plans { border-top: 1px solid var(--line); }
.plan { display: grid; grid-template-columns: 200px 1fr auto 24px; align-items: center; gap: 24px; padding: 16px 0; border-bottom: 1px solid var(--line); transition: background-color 150ms var(--ease), padding 150ms var(--ease); }
.plan:hover { background: var(--active); padding-left: 12px; padding-right: 12px; }
.plan__title { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; }
.plan__price { font-size: 18px; letter-spacing: -0.02em; }
.plan__price small { font-size: 12px; color: var(--g2); letter-spacing: 0; }
.plan__go { color: var(--g2); transition: color 150ms, transform 150ms var(--ease); }
.plan:hover .plan__go { color: var(--fg); transform: translateX(3px); }

@media (max-width: 860px) {
  .hero__waves { opacity: .5; }
  .sec { padding: 80px 0; }
  .flow-wrap { overflow-x: auto; margin: 0 calc(var(--gutter) * -1); padding: 8px var(--gutter) 40px; }
  .flow-wrap :deep(.flow) { min-width: 940px; }
  .steps { grid-template-columns: 1fr; }
  .step + .step { padding-left: 0; border-left: 0; border-top: 1px solid var(--line); margin-top: 18px; }
  .plan { grid-template-columns: 1fr auto; gap: 6px 16px; }
  .plan__go { display: none; }
}
</style>
