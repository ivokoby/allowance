<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { ArrowRight, Check, Minus, Plus, ShieldCheck } from 'lucide-vue-next'
import { allowance } from '@/services'
import { useWallet } from '@/wallet/useWallet'
import WalletButton from '@/components/WalletButton.vue'
import { ada, formatInterval, formatUnits } from '@/lib/format'

const route = useRoute()
const router = useRouter()
const wallet = useWallet()

const plans = allowance.plans()
const plan = computed(() => allowance.plan(String(route.params.planId || '')) ?? plans[0]!)
const merchant = computed(() => allowance.merchants().find((m) => m.id === plan.value.merchantId)!)

const periods = ref(plan.value.suggestedPeriods)
watch(plan, (p) => (periods.value = p.suggestedPeriods))
const deposit = computed(() => plan.value.price * BigInt(periods.value))

const busy = ref(false)
const error = ref('')
const done = ref(false)

// Test tUSD: anyone may mint it on a testnet, so a new wallet can try the flow.
const tokenBalance = computed(() => {
  const unit = plan.value.token.unit
  return wallet.state.wallet?.assets.find((a) => a.unit === unit)?.quantity ?? 0n
})
const minting = ref(false)
const minted = ref('')
async function getTestTokens() {
  minting.value = true
  error.value = ''
  try {
    await allowance.faucet(100_000_000n)
    minted.value = '100 tUSD are on their way to your wallet (about 20 seconds).'
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not mint test tokens'
  } finally {
    minting.value = false
  }
}

async function subscribe() {
  busy.value = true
  error.value = ''
  try {
    await allowance.subscribe(plan.value.id, deposit.value)
    done.value = true
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not subscribe'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="wrap page">
    <div class="page-head">
      <div>
        <RouterLink to="/plans" class="back c-dim">← All plans</RouterLink>
        <p class="label"><i class="sq" :style="{ background: merchant.color }" />{{ merchant.name }}</p>
        <h1 class="h-lg">Subscribe to <span class="it">{{ plan.title }}</span></h1>
      </div>
      <div class="actions">
        <RouterLink v-for="p in plans.filter((x) => x.merchantId === plan.merchantId)" :key="p.id" :to="`/subscribe/${p.id}`" class="btn btn--ghost btn--sm" :class="{ on: p.id === plan.id }">{{ p.title }}</RouterLink>
      </div>
    </div>

    <div class="grid">
      <section class="summary">
        <p class="c-muted">{{ plan.blurb }}</p>

        <div class="price">
          <span class="price__num amt">{{ formatUnits(plan.price) }}</span>
          <span class="c-dim"><span class="amt">{{ plan.token.symbol }}</span> / {{ formatInterval(plan.interval) }}</span>
        </div>

        <div class="sentence">
          <ShieldCheck :size="16" :stroke-width="1.5" style="color: var(--c-rule)" />
          <p>
            <b>{{ merchant.name }}</b> can charge you up to <b class="amt">{{ formatUnits(plan.price) }} {{ plan.token.symbol }}</b> /
            <b>{{ formatInterval(plan.interval) }}</b>, starting today, and only to its own address. <span class="c-dim">Nothing more.</span>
          </p>
        </div>

        <ul class="rules">
          <li><span class="tagline"><i class="sq" style="background: var(--c-rule)" /><code>token_period_limit</code></span><span class="c-muted">≤ {{ formatUnits(plan.price) }} {{ plan.token.symbol }} per period, no ADA out</span></li>
          <li><span class="tagline"><i class="sq" style="background: var(--c-rule)" /><code>full_recipient_allow_list</code></span><span class="c-muted">only to {{ merchant.name }}</span></li>
          <li><span class="tagline"><i class="sq" style="background: var(--c-sub)" /><code>admin</code></span><span class="c-muted">you — cancel any time</span></li>
        </ul>
      </section>

      <section class="pay">
        <template v-if="!done">
          <div class="field">
            <span>Pre-fund</span>
            <div class="stepper">
              <button class="btn btn--line btn--sm" :disabled="periods <= 1" aria-label="One period less" @click="periods--"><Minus :stroke-width="1.5" /></button>
              <span class="stepper__val">{{ periods }} period{{ periods === 1 ? '' : 's' }}</span>
              <button class="btn btn--line btn--sm" :disabled="periods >= 12" aria-label="One period more" @click="periods++"><Plus :stroke-width="1.5" /></button>
            </div>
            <small>You can top up or withdraw it all later.</small>
          </div>

          <dl class="totals">
            <div><dt>Deposit into your wallet</dt><dd>{{ formatUnits(deposit) }} {{ plan.token.symbol }}</dd></div>
            <div><dt>Refundable ADA locked <span class="c-dim">(wallet + 3 rule deposits)</span></dt><dd>{{ ada(allowance.lockedLovelace) }} tADA</dd></div>
            <div><dt>Network fee</dt><dd class="c-dim">shown by your wallet</dd></div>
            <div v-if="allowance.mode === 'chain' && wallet.connected.value"><dt>In your wallet</dt><dd>{{ formatUnits(tokenBalance) }} {{ plan.token.symbol }}</dd></div>
          </dl>

          <div v-if="allowance.mode === 'chain' && wallet.connected.value && tokenBalance < deposit" class="faucet">
            <button class="btn btn--line btn--sm" :disabled="minting" @click="getTestTokens">{{ minting ? 'Waiting for signature…' : 'Get 100 test tUSD' }}</button>
            <small class="c-dim">{{ minted || 'Testnet only: anyone may mint tUSD.' }}</small>
          </div>

          <div class="cta">
            <button v-if="wallet.connected.value" class="btn btn--solid btn--lg" :disabled="busy" @click="subscribe">
              {{ busy ? 'Waiting for signature…' : 'Sign and subscribe' }} <ArrowRight v-if="!busy" :stroke-width="1.5" />
            </button>
            <template v-else>
              <WalletButton />
              <span class="c-dim">Connect a wallet to subscribe.</span>
            </template>
          </div>
          <p v-if="error" class="err">{{ error }}</p>
        </template>

        <div v-else class="done">
          <Check :size="20" :stroke-width="1.5" style="color: var(--c-token)" />
          <h2 class="h-md">You’re subscribed</h2>
          <p class="c-muted">Your wallet holds {{ formatUnits(deposit) }} {{ plan.token.symbol }}. {{ merchant.name }} can take {{ formatUnits(plan.price) }} per period.</p>
          <button class="btn btn--solid" @click="router.push('/subscriptions')">See my subscriptions <ArrowRight :stroke-width="1.5" /></button>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.actions .on { color: var(--fg); background: var(--active); }
.back { display: inline-block; margin-bottom: 14px; font-size: 12px; }
.back:hover { color: var(--fg); }
.grid { display: grid; grid-template-columns: 1.15fr 1fr; gap: 64px; align-items: start; }
.summary { display: grid; gap: 28px; }
.price { display: flex; align-items: baseline; gap: 12px; }
.price__num { font-size: 56px; letter-spacing: -0.045em; line-height: 1; }
.sentence { display: grid; grid-template-columns: 16px 1fr; gap: 12px; padding: 16px 0; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); font-size: 15px; line-height: 1.55; }
.sentence b { font-weight: 500; }
.rules li { display: grid; grid-template-columns: 240px 1fr; gap: 16px; padding: 10px 0; border-bottom: 1px solid var(--line); }
.rules code { color: var(--fg); }
.pay { display: grid; gap: 28px; padding-left: 40px; border-left: 1px solid var(--line); }
.stepper { display: flex; align-items: center; gap: 14px; }
.stepper__val { font-size: 22px; letter-spacing: -0.02em; min-width: 120px; text-align: center; }
.totals { display: grid; }
.totals div { display: flex; justify-content: space-between; gap: 16px; padding: 10px 0; border-bottom: 1px solid var(--line); }
.totals div:first-child { border-top: 1px solid var(--line); }
.totals dt { color: var(--g1); }
.cta { display: flex; align-items: center; gap: 14px; }
.faucet { display: flex; align-items: center; gap: 12px; }
.done { display: grid; gap: 12px; justify-items: start; }
@media (max-width: 860px) {
  .grid { grid-template-columns: 1fr; gap: 40px; }
  .pay { padding-left: 0; border-left: 0; padding-top: 28px; border-top: 1px solid var(--line); }
  .rules li { grid-template-columns: 1fr; gap: 4px; }
  .actions { flex-wrap: wrap; }
}
</style>
