<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { ArrowRight, Bot } from 'lucide-vue-next'
import PixelWaves from '@/components/PixelWaves.vue'
import FlowDiagram from '@/components/FlowDiagram.vue'
import { allowance } from '@/services'
import { formatInterval, formatUnits } from '@/lib/format'

const plans = allowance.plans()
const merchant = (id: string) => allowance.merchants().find((m) => m.id === id)!

const steps = [
  {
    n: '01',
    color: 'var(--c-sub)',
    title: 'You open your own wallet',
    body: 'Subscribing creates a smart wallet that belongs to you. You deposit stablecoins for a few periods. Nobody else holds your money.',
  },
  {
    n: '02',
    color: 'var(--c-merchant)',
    title: 'The merchant gets an allowance',
    body: 'The wallet’s rules let the merchant take the agreed amount once per period, only to their own address. Anything else is rejected by the chain.',
  },
  {
    n: '03',
    color: 'var(--c-token)',
    title: 'You cancel in one signature',
    body: 'Close the wallet whenever you want. The unused balance and the ADA deposits come straight back to you.',
  },
]

const rules = [
  { name: 'token_period_limit', who: 'Allowance', text: 'At most the price, per period, counted from the day you subscribed. No ADA or other tokens can leave.' },
  { name: 'full_recipient_allow_list', who: 'contracts-library', text: 'Payments may only go to the merchant’s address.' },
  { name: 'smart_wallet (admin)', who: 'contracts-library', text: 'You are the admin: you can top up, change the rules or close the wallet at any time.' },
]
</script>

<template>
  <section class="hero">
    <PixelWaves class="hero__waves" />
    <div class="wrap hero__in">
      <p class="label" v-reveal>Stablecoin subscriptions on Cardano</p>
      <h1 class="h-xl hero__h1" v-reveal="80">Recurring payments on Cardano. <span class="muted">Without handing over your funds.</span></h1>
      <p class="lede" v-reveal="160">
        Allowance is direct debit for Cardano. The money stays in a wallet you own, and the merchant can only take the agreed amount, once per period.
        The limit is enforced on-chain, not promised.
      </p>
      <div class="hero__cta" v-reveal="240">
        <RouterLink to="/subscribe/live-demo" class="btn btn--solid btn--lg">Try a subscription <ArrowRight :stroke-width="1.5" /></RouterLink>
        <RouterLink to="/merchant" class="btn btn--ghost btn--lg">I’m a merchant</RouterLink>
      </div>
      <dl class="hero__meta" v-reveal="320">
        <div><dt class="label">Custody</dt><dd>None. You are the wallet’s admin.</dd></div>
        <div><dt class="label">Limit</dt><dd>Price per period, checked by a validator</dd></div>
        <div><dt class="label">Cancel</dt><dd>One signature, everything comes back</dd></div>
      </dl>
    </div>
  </section>

  <section id="flow" class="sec">
    <div class="wrap">
      <div class="sec-head">
        <div>
          <p class="label">The idea</p>
          <h2 class="h-lg">Your money stays with you. <span class="muted">The rules sit in the middle.</span></h2>
        </div>
        <p class="meta">Every charge is checked on-chain</p>
      </div>
      <div class="flow-wrap" v-reveal><FlowDiagram /></div>
    </div>
  </section>

  <section id="how" class="sec">
    <div class="wrap">
      <div class="sec-head">
        <div>
          <p class="label">How it works</p>
          <h2 class="h-lg">A wallet with rules. <span class="muted">Not a promise.</span></h2>
        </div>
      </div>
      <ol class="steps">
        <li v-for="(s, i) in steps" :key="s.n" v-reveal="i * 90" class="step">
          <span class="step__n mono" :style="{ color: s.color }">{{ s.n }}</span>
          <h3 class="h-md">{{ s.title }}</h3>
          <p class="c-muted">{{ s.body }}</p>
        </li>
      </ol>
    </div>
  </section>

  <section id="rules" class="sec">
    <div class="wrap rules">
      <div>
        <p class="label">In plain words</p>
        <h2 class="h-lg">“Northwind can charge you up to 10 tUSD every 30 days. <span class="muted">Nothing more.”</span></h2>
        <p class="lede rules__lede">Every subscription is the same sentence, written as on-chain rules that run on each charge.</p>
      </div>
      <ul class="rules__list">
        <li v-for="(r, i) in rules" :key="r.name" v-reveal="i * 80">
          <span class="tagline"><i class="sq" style="background: var(--c-rule)" /><code>{{ r.name }}</code><span class="label">{{ r.who }}</span></span>
          <p class="c-muted">{{ r.text }}</p>
        </li>
      </ul>
    </div>
  </section>

  <section id="plans" class="sec">
    <div class="wrap">
      <div class="sec-head">
        <div>
          <p class="label">Example plans</p>
          <h2 class="h-lg">Pick one and subscribe <span class="muted">with a test wallet.</span></h2>
        </div>
        <p class="meta">Preprod · tUSD test stablecoin</p>
      </div>
      <ul class="plans">
        <li v-for="p in plans" :key="p.id" class="plan">
          <span class="tagline"><i class="sq" :style="{ background: merchant(p.merchantId).color }" />{{ merchant(p.merchantId).name }}</span>
          <span class="plan__title">
            <Bot v-if="p.persona === 'agent'" :size="14" :stroke-width="1.5" class="c-dim" />
            {{ p.title }}
          </span>
          <span class="plan__price">{{ formatUnits(p.price) }} <small>{{ p.token.symbol }} / {{ formatInterval(p.interval) }}</small></span>
          <RouterLink :to="`/subscribe/${p.id}`" class="btn btn--line btn--sm">Subscribe <ArrowRight :stroke-width="1.5" /></RouterLink>
        </li>
      </ul>
    </div>
  </section>

  <section id="agents" class="sec">
    <div class="wrap agents">
      <div>
        <p class="label"><span class="tagline"><i class="sq" style="background: var(--c-sub)" />For AI agents</span></p>
        <h2 class="h-lg">Give your agent a budget, <span class="muted">not your keys.</span></h2>
      </div>
      <p class="lede">
        The same wallet works for software: an agent can pay its providers up to 50 tUSD a week, and only them. If it misbehaves, the worst case is one week’s budget.
      </p>
      <RouterLink to="/subscribe/agent-budget" class="btn btn--line">Set up an agent budget <ArrowRight :stroke-width="1.5" /></RouterLink>
    </div>
  </section>
</template>

<style scoped>
.hero { position: relative; overflow: hidden; min-height: calc(100vh - var(--nav-h)); display: flex; align-items: center; margin-top: calc(var(--nav-h) * -1); padding-top: var(--nav-h); }
.hero__waves { inset: 0; }
.hero__in { position: relative; padding-top: 80px; padding-bottom: 80px; }
.hero__h1 { margin: 18px 0 22px; max-width: 760px; }
.hero__cta { display: flex; gap: 8px; margin-top: 32px; flex-wrap: wrap; }
.hero__meta { display: grid; grid-template-columns: repeat(3, minmax(0, 220px)); gap: 28px; margin-top: 72px; padding-top: 20px; border-top: 1px solid var(--line); max-width: 720px; }
.hero__meta dd { margin-top: 6px; color: var(--g1); }

.sec { padding: 112px 0; border-top: 1px solid var(--line); scroll-margin-top: var(--nav-h); }
.sec-head { display: grid; grid-template-columns: 1fr auto; align-items: end; gap: 24px; margin-bottom: 48px; }
.sec-head .label { margin-bottom: 14px; }
.sec-head .meta { color: var(--g2); font-size: 12px; }

.steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-top: 1px solid var(--line); }
.step { display: grid; gap: 10px; align-content: start; padding: 24px 28px 8px 0; }
.step + .step { padding-left: 28px; border-left: 1px solid var(--line); }
.step__n { font-size: 12px; margin-bottom: 18px; }

.rules { display: grid; grid-template-columns: 1.1fr 1fr; gap: 64px; align-items: start; }
.rules .label { margin-bottom: 14px; }
.rules__lede { margin-top: 18px; }
.rules__list { display: grid; }
.rules__list li { display: grid; gap: 8px; padding: 18px 0; border-bottom: 1px solid var(--line); }
.rules__list li:first-child { border-top: 1px solid var(--line); }
.rules__list code { color: var(--fg); }

.flow-wrap { padding: 8px 0; }
.plans { border-top: 1px solid var(--line); }
.plan { display: grid; grid-template-columns: 200px 1fr auto auto; align-items: center; gap: 24px; padding: 16px 0; border-bottom: 1px solid var(--line); }
.plan__title { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; }
.plan__price { font-size: 18px; letter-spacing: -0.02em; }
.plan__price small { font-size: 12px; color: var(--g2); letter-spacing: 0; }

.agents { display: grid; grid-template-columns: 1fr 1fr; gap: 24px 64px; align-items: end; }
.agents .label { margin-bottom: 14px; }
.agents .btn { grid-column: 2; justify-self: start; }

@media (max-width: 860px) {
  .hero__waves { opacity: .38; }
  .flow-wrap { overflow-x: auto; margin: 0 calc(var(--gutter) * -1); padding: 8px var(--gutter); }
  .flow-wrap :deep(.flow) { min-width: 720px; }
  .hero__meta { grid-template-columns: 1fr; gap: 16px; margin-top: 48px; }
  .sec { padding: 80px 0; }
  .sec-head, .rules, .agents { grid-template-columns: 1fr; gap: 24px; }
  .agents .btn { grid-column: 1; }
  .steps { grid-template-columns: 1fr; }
  .step + .step { padding-left: 0; border-left: 0; border-top: 1px solid var(--line); }
  .plan { grid-template-columns: 1fr auto; gap: 8px 16px; }
}
</style>
