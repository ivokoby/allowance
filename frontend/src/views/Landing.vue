<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { ArrowRight, Check, Minus, X } from 'lucide-vue-next'
import PixelWaves from '@/components/PixelWaves.vue'
import PixelIcon from '@/components/PixelIcon.vue'
import FlowDiagram from '@/components/FlowDiagram.vue'
import ScrambleText from '@/components/ScrambleText.vue'
import { allowance, mode } from '@/services'
import { formatAgo, formatInterval, formatUnits } from '@/lib/format'
import { GLYPHS } from '@/lib/pixel'
import { network } from '@/config'
import { useNow } from '@/lib/useNow'

const now = useNow(15_000)

// Featured merchants only: shops from the on-chain directory are listed under Plans.
const plans = computed(() => allowance.plans().filter((p) => allowance.merchants().find((m) => m.id === p.merchantId)?.featured))
const merchant = (id: string) => allowance.merchants().find((m) => m.id === id)

/** What is on chain right now. */
const live = computed(() => {
  const accounts = allowance.accounts()
  const lastCharge = allowance.events().find((e) => e.kind === 'charge')
  return {
    wallets: accounts.length,
    allowances: accounts.reduce((n, a) => n + a.rows.length, 0),
    held: accounts.reduce((n, a) => n + a.balance, 0n),
    lastCharge: lastCharge ? formatAgo(lastCharge.at, now.value) : 'none yet',
    ready: mode.value === 'sandbox' || allowance.sync.ready,
  }
})

const steps = [
  { n: '01', color: 'var(--c-sub)', title: 'Deposit', body: 'Into a wallet only you control.' },
  { n: '02', color: 'var(--c-merchant)', title: 'Get charged', body: 'Up to the limit, once per period.' },
  { n: '03', color: 'var(--c-token)', title: 'Cancel', body: 'One signature. Everything comes back.' },
]

const uses = [
  { glyph: GLYPHS.play, motion: 'shimmer', color: '#3b82f6', title: 'Subscriptions', body: 'A tool, an API, a publication. Charged once per period without signing again.', price: '10 tUSD', per: '30 days', to: '/plans', cta: 'Browse plans' },
  { glyph: GLYPHS.robot, motion: 'scan', color: '#eab308', title: 'Pay per use, with a cap', body: 'A provider bills what you, or your AI agent, used. Never above the cap.', price: '50 tUSD', per: '7 days', to: '/agent', cta: 'See an agent’s budget' },
  { glyph: GLYPHS.dao, motion: 'ripple', color: '#2dd4bf', title: 'Team and DAO budgets', body: 'A treasury lets a contributor draw a fixed amount a month. No signing round per invoice.', price: '500 tUSD', per: '30 days', to: '/wallet', cta: 'See a wallet' },
] as const

/** Who can do what: the gap Allowance fills. */
const compare = [
  { what: 'The merchant charges on its own', card: true, push: false, allowance: true },
  { what: 'A hard limit the payer sets', card: false, push: null, allowance: true },
  { what: 'Money stays with the payer until charged', card: null, push: true, allowance: true },
  { what: 'Works without a bank or a card network', card: false, push: true, allowance: true },
]
</script>

<template>
  <section class="hero">
    <PixelWaves class="hero__waves" />
    <div class="wrap hero__in">
      <h1 class="hero__title"><ScrambleText text="Allowance" :delay="250" :stagger="85" /></h1>
      <p class="hero__sub" v-reveal="700">Cards can pull money. Wallets can only push.</p>
      <p class="hero__lede" v-reveal="780">Allowance adds the pull to Cardano, with a limit the chain enforces: a fixed amount per period, to one address, until you cancel.</p>
      <div class="hero__cta" v-reveal="850">
        <RouterLink to="/wallet" class="btn btn--solid btn--lg">See a live wallet <ArrowRight :stroke-width="1.5" /></RouterLink>
        <RouterLink to="/plans" class="btn btn--line btn--lg">Browse plans</RouterLink>
        <RouterLink to="/merchant" class="btn btn--ghost btn--lg">For merchants</RouterLink>
      </div>
    </div>
  </section>

  <section class="ticker" aria-label="On chain right now">
    <div class="wrap ticker__in">
      <span class="ticker__tag"><i class="sq pulse" :style="{ background: mode === 'live' ? 'var(--c-token)' : 'var(--c-queue)' }" />{{ mode === 'live' ? `Live on ${network.label}` : 'Sandbox' }}</span>
      <dl class="ticker__nums" :class="{ loading: !live.ready }">
        <div><dt>Wallets open</dt><dd>{{ live.wallets }}</dd></div>
        <div><dt>Allowances</dt><dd>{{ live.allowances }}</dd></div>
        <div><dt>Held by their owners</dt><dd><span class="amt">{{ formatUnits(live.held) }}</span> <small>{{ allowance.token.symbol }}</small></dd></div>
        <div><dt>Last charge</dt><dd>{{ live.lastCharge }}</dd></div>
      </dl>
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

  <section id="uses" class="sec">
    <div class="wrap">
      <p class="label"><ScrambleText text="What it is for" :stagger="35" /></p>
      <h2 class="h-lg">Three payments wallets <span class="muted">could not make.</span></h2>
      <ul class="uses">
        <li v-for="(u, i) in uses" :key="u.title" v-reveal="i * 90">
          <RouterLink :to="u.to" class="card use">
            <span class="use__icon" :style="{ '--accent': u.color }"><PixelIcon :pattern="u.glyph" :px="6" :gap="1" :motion="u.motion" :color="u.color" /></span>
            <h3 class="h-md">{{ u.title }}</h3>
            <p class="c-dim">{{ u.body }}</p>
            <p class="use__price"><span class="amt">{{ u.price }}</span> <small>/ {{ u.per }}</small></p>
            <span class="link use__cta">{{ u.cta }} <ArrowRight :size="12" :stroke-width="1.5" /></span>
          </RouterLink>
        </li>
      </ul>

      <div class="cmp" v-reveal>
        <table class="cmp__table">
          <thead>
            <tr><th /><th>Card on file</th><th>Wallet transfer</th><th class="cmp__us">Allowance</th></tr>
          </thead>
          <tbody>
            <tr v-for="c in compare" :key="c.what">
              <td>{{ c.what }}</td>
              <td v-for="(v, k) in [c.card, c.push, c.allowance]" :key="k" :class="{ cmp__us: k === 2 }">
                <Check v-if="v === true" :size="15" :stroke-width="2" class="yes" aria-label="Yes" />
                <X v-else-if="v === false" :size="15" :stroke-width="1.5" class="no" aria-label="No" />
                <Minus v-else :size="15" :stroke-width="1.5" class="na" aria-label="Does not apply" />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>

  <section id="plans" class="sec">
    <div class="wrap">
      <p class="label"><ScrambleText text="Try it" :stagger="35" /></p>
      <h2 class="h-lg">Subscribe on <span class="muted">{{ network.label.toLowerCase() }}.</span></h2>
      <p class="c-dim plans-lead">
        Demo plans, live on chain. No wallet? The sandbox runs every step in your browser.
        <RouterLink to="/plans" class="more">Every shop and plan <ArrowRight :size="12" :stroke-width="1.5" /></RouterLink>
      </p>
      <ul class="plans">
        <li v-for="p in plans" :key="p.id">
          <RouterLink :to="`/subscribe/${p.id}`" class="plan">
            <span class="tagline c-muted"><i class="sq" :style="{ background: merchant(p.merchantId)?.color }" />{{ merchant(p.merchantId)?.name }}</span>
            <span class="plan__title">{{ p.title }}</span>
            <span class="plan__price"><span class="amt">{{ formatUnits(p.price) }} {{ p.token.symbol }}</span> <small>/ {{ formatInterval(p.interval) }}</small></span>
            <ArrowRight :size="16" :stroke-width="1.5" class="plan__go" />
          </RouterLink>
        </li>
      </ul>
    </div>
  </section>

  <section class="sec close">
    <div class="wrap close__in">
      <p class="close__num" v-reveal><span class="amt">$67M</span> in stablecoins sit on Cardano. <span class="muted">Its largest lending market uses 1% of what it holds.</span></p>
      <p class="c-dim close__src" v-reveal="120">The dollars are here. Recurring payments are somewhere for them to go. Figures: Cardano DeFi Ecosystem Audit, AlphaGrowth, September 2026.</p>
      <div class="hero__cta" v-reveal="200">
        <RouterLink to="/merchant/new" class="btn btn--solid btn--lg">Open your shop <ArrowRight :stroke-width="1.5" /></RouterLink>
        <RouterLink to="/security" class="btn btn--ghost btn--lg">How it is secured</RouterLink>
      </div>
    </div>
  </section>
</template>

<style scoped>
.hero { position: relative; overflow: hidden; min-height: calc(100vh - 76px); display: flex; align-items: flex-end; margin-top: calc(var(--nav-h) * -1); padding-top: var(--nav-h); }
.hero__waves { inset: 0; }
.hero__in { position: relative; padding-top: 64px; padding-bottom: 64px; }
.hero__title {
  font-family: var(--serif); font-style: italic; font-weight: 400;
  font-size: clamp(76px, 13vw, 184px); line-height: .9; letter-spacing: -0.02em;
  margin-left: -0.04em;
}
.hero__sub { margin-top: 18px; font-size: clamp(18px, 1.9vw, 26px); letter-spacing: -0.02em; color: var(--fg); }
.hero__lede { margin-top: 10px; max-width: 540px; font-size: 15px; line-height: 1.6; color: var(--g1); text-wrap: pretty; }
.hero__cta { display: flex; gap: 8px; margin-top: 28px; flex-wrap: wrap; }

.ticker { border-top: 1px solid var(--line); background: var(--surface); }
.ticker__in { display: flex; align-items: center; gap: 40px; min-height: 76px; }
.ticker__tag { display: inline-flex; align-items: center; gap: 8px; font-family: var(--mono); font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--g1); white-space: nowrap; }
.ticker__nums { display: flex; gap: 48px; flex-wrap: wrap; transition: opacity 300ms; }
.ticker__nums.loading { opacity: .3; }
.ticker__nums dt { font-size: 11px; color: var(--g2); }
.ticker__nums dd { font-size: 18px; letter-spacing: -0.02em; }
.ticker__nums small { font-size: 12px; color: var(--g2); letter-spacing: 0; }

.sec { padding: 112px 0; border-top: 1px solid var(--line); scroll-margin-top: var(--nav-h); }
.sec .label { margin-bottom: 14px; font-family: var(--mono); font-size: 11px; text-transform: uppercase; letter-spacing: .06em; }
.sec .h-lg { margin-bottom: 48px; }

.flow-wrap { padding: 8px 0 56px; }

.steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-top: 1px solid var(--line); }
.step { display: grid; gap: 6px; align-content: start; padding: 22px 28px 0 0; }
.step + .step { padding-left: 28px; border-left: 1px solid var(--line); }
.step__n { font-size: 11px; margin-bottom: 12px; }

.uses { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.uses li { display: grid; }
.use { display: grid; gap: 10px; align-content: start; padding: 22px; transition: border-color 200ms, transform 200ms var(--ease); }
.use:hover { border-color: var(--line2); transform: translateY(-2px); }
.use__icon { display: grid; place-items: center; width: 52px; height: 52px; border-radius: 10px; margin-bottom: 8px; background: color-mix(in srgb, var(--accent) 9%, transparent); border: 1px solid color-mix(in srgb, var(--accent) 22%, transparent); }
.use__price { font-size: 22px; letter-spacing: -0.03em; margin-top: 6px; }
.use__price small { font-size: 12px; color: var(--g2); letter-spacing: 0; }
.use__cta { font-size: 12px; margin-top: 4px; }

.cmp { margin-top: 56px; overflow-x: auto; }
.cmp__table { width: 100%; border-collapse: collapse; min-width: 560px; }
.cmp__table th { font-weight: 400; font-size: 12px; color: var(--g2); padding: 12px; text-align: center; white-space: nowrap; }
.cmp__table td { padding: 14px 12px; border-top: 1px solid var(--line); text-align: center; }
.cmp__table td:first-child { text-align: left; padding-left: 0; color: var(--g1); }
.cmp__us { background: rgba(34, 197, 94, .05); }
th.cmp__us { color: var(--c-mint); border-radius: 10px 10px 0 0; }
.yes { color: var(--c-token); }
.no { color: var(--c-warn); }
.na { color: var(--g3); }

.plans-lead { margin: -32px 0 24px; }
.more { display: inline-flex; align-items: center; gap: 4px; color: var(--g1); margin-left: 6px; }
.more:hover { color: var(--fg); }
.plans { border-top: 1px solid var(--line); }
.plan { display: grid; grid-template-columns: 200px 1fr auto 24px; align-items: center; gap: 24px; padding: 16px 0; border-bottom: 1px solid var(--line); transition: background-color 150ms var(--ease), padding 150ms var(--ease); }
.plan:hover { background: var(--active); padding-left: 12px; padding-right: 12px; }
.plan__title { font-weight: 500; }
.plan__price { font-size: 18px; letter-spacing: -0.02em; }
.plan__price small { font-size: 12px; color: var(--g2); letter-spacing: 0; }
.plan__go { color: var(--g2); transition: color 150ms, transform 150ms var(--ease); }
.plan:hover .plan__go { color: var(--fg); transform: translateX(3px); }

.close__in { display: grid; gap: 18px; }
.close__num { font-size: clamp(26px, 3.4vw, 44px); line-height: 1.15; letter-spacing: -0.03em; max-width: 900px; text-wrap: balance; }
.close__num .muted { color: var(--g2); }
.close__src { max-width: 620px; }

@media (max-width: 860px) {
  .hero__waves { opacity: .5; }
  .hero { min-height: calc(100svh - 40px); }
  .ticker__in { flex-direction: column; align-items: flex-start; gap: 14px; padding-top: 18px; padding-bottom: 18px; }
  .ticker__nums { gap: 16px 28px; }
  .sec { padding: 72px 0; }
  .sec .h-lg { margin-bottom: 32px; }
  .flow-wrap { padding: 0 0 40px; }
  .steps { grid-template-columns: 1fr; }
  .step + .step { padding-left: 0; border-left: 0; border-top: 1px solid var(--line); margin-top: 18px; }
  .uses { grid-template-columns: 1fr; }
  .plans-lead { margin-top: -16px; }
  .plan { grid-template-columns: 1fr auto; gap: 6px 16px; }
  .plan__go { display: none; }
}
</style>
