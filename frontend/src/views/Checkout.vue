<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { ArrowRight, ArrowUpRight, Check, Minus, Plus } from 'lucide-vue-next'
import { allowance, hasLive, mode, setMode } from '@/services'
import { useWallet } from '@/wallet/useWallet'
import WalletButton from '@/components/WalletButton.vue'
import PixelIcon from '@/components/PixelIcon.vue'
import { GLYPHS } from '@/lib/pixel'
import { ada, formatInterval, formatUnits } from '@/lib/format'
import { network } from '@/config'

const route = useRoute()
const wallet = useWallet()

const plan = computed(() => allowance.plan(String(route.params.planId || '')) ?? allowance.plans()[0]!)
const merchant = computed(() => allowance.merchants().find((m) => m.id === plan.value.merchantId)!)
const siblings = computed(() => allowance.plans().filter((x) => x.merchantId === plan.value.merchantId))

/** The visitor's own Allowance wallet, when there is one to add this plan to. */
const own = computed(() => (allowance.canSign() ? allowance.account() : undefined))
const already = computed(() => own.value?.rows.some((r) => r.planId === plan.value.id) ?? false)

const periods = ref(plan.value.suggestedPeriods)
watch(plan, (p) => (periods.value = p.suggestedPeriods))
const minPeriods = computed(() => (own.value && own.value.balance >= plan.value.price ? 0 : 1))
const deposit = computed(() => plan.value.price * BigInt(periods.value))
const symbol = computed(() => plan.value.token.symbol)

const busy = ref(false)
const error = ref('')
const done = ref(false)
watch(() => route.params.planId, () => (done.value = false))

// Test tUSD: anyone may mint it on a testnet, so a new wallet can try the flow.
const walletTokens = computed(() => wallet.state.wallet?.assets.find((a) => a.unit === plan.value.token.unit)?.quantity ?? 0n)
const canAct = computed(() => mode.value === 'sandbox' || wallet.connected.value)
const short = computed(() => mode.value === 'live' && wallet.connected.value && walletTokens.value < deposit.value)

async function run(action: () => Promise<unknown>, after?: () => void) {
  busy.value = true
  error.value = ''
  try {
    await action()
    after?.()
  } catch (e) {
    error.value = e instanceof Error ? e.message.split('. ')[0]! : 'It could not be done'
  } finally {
    busy.value = false
  }
}
const subscribe = () => run(() => allowance.subscribe(plan.value.id, deposit.value), () => (done.value = true))
const getTestTokens = () => run(() => allowance.faucet(100_000_000n))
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
        <RouterLink v-for="p in siblings" :key="p.id" :to="`/subscribe/${p.id}`" class="btn btn--ghost btn--sm" :class="{ on: p.id === plan.id }">{{ p.title }}</RouterLink>
      </div>
    </div>

    <div class="grid">
      <section class="summary">
        <p class="c-muted">{{ plan.blurb }}</p>

        <div class="price">
          <span class="price__num amt">{{ formatUnits(plan.price) }}</span>
          <span class="c-dim"><span class="amt">{{ symbol }}</span> / {{ formatInterval(plan.interval) }}</span>
        </div>

        <ul class="promises">
          <li>
            <PixelIcon :pattern="GLYPHS.coin" :px="4" :gap="1" motion="ripple" color="#86efac" />
            <div><b>At most <span class="amt">{{ formatUnits(plan.price) }} {{ symbol }}</span> / {{ formatInterval(plan.interval) }}</b><span class="c-dim">A missed period is gone. It never adds up.</span></div>
          </li>
          <li>
            <PixelIcon :seed="merchant.name" :size="5" :px="4" :gap="1" motion="shimmer" :color="merchant.color" />
            <div><b>Only to {{ merchant.name }}</b><span class="c-dim">The payment address is fixed when you sign.</span></div>
          </li>
          <li>
            <PixelIcon :pattern="GLYPHS.shield" :px="4" :gap="1" motion="scan" color="#2dd4bf" />
            <div><b>The chain checks every charge</b><span class="c-dim">A charge that breaks a limit is not a valid transaction.</span></div>
          </li>
          <li>
            <PixelIcon :pattern="GLYPHS.person" :px="4" :gap="1" motion="shimmer" color="#a855f7" />
            <div><b>You cancel with one signature</b><span class="c-dim">Withdraw or close at any time. Nobody else can.</span></div>
          </li>
        </ul>

        <details class="new">
          <summary>New to Cardano? Three steps to try it on {{ network.label }}</summary>
          <ol>
            <li><b>Get a wallet.</b> Install <a href="https://www.lace.io" target="_blank" rel="noopener">Lace <ArrowUpRight :size="11" :stroke-width="1.5" /></a> and switch it to {{ network.label }} in its settings.</li>
            <li><b>Get test ADA.</b> Paste your address in the <a href="https://docs.cardano.org/cardano-testnets/tools/faucet" target="_blank" rel="noopener">testnet faucet <ArrowUpRight :size="11" :stroke-width="1.5" /></a>. It pays the network fees.</li>
            <li><b>Get test {{ symbol }}.</b> Connect here and press “Get 100 test {{ symbol }}”. It is a test token anyone can mint.</li>
          </ol>
          <p class="c-dim">Or skip all of it: the sandbox runs the whole flow in your browser.</p>
        </details>
      </section>

      <section class="card pay">
        <template v-if="!done">
          <div class="field">
            <span>Pre-fund</span>
            <div class="stepper">
              <button class="btn btn--line btn--sm" :disabled="periods <= minPeriods" aria-label="One period less" @click="periods--"><Minus :stroke-width="1.5" /></button>
              <span class="stepper__val">{{ periods }} period{{ periods === 1 ? '' : 's' }}</span>
              <button class="btn btn--line btn--sm" :disabled="periods >= 12" aria-label="One period more" @click="periods++"><Plus :stroke-width="1.5" /></button>
            </div>
            <small>It stays yours. Add more or withdraw it all later.</small>
          </div>

          <div class="sign">
            <p class="label">What you are about to sign</p>
            <ol>
              <li v-if="!own"><i class="sq" style="background: var(--c-sub)" /><span>Open <b>your Allowance wallet</b>, owned by your key</span></li>
              <li v-else><i class="sq" style="background: var(--c-sub)" /><span>Use <b>the wallet you already have</b> ({{ formatUnits(own.balance) }} {{ symbol }}, {{ own.rows.length }} allowance{{ own.rows.length === 1 ? '' : 's' }})</span></li>
              <li v-if="deposit > 0n"><i class="sq" style="background: var(--c-token)" /><span>Move <b class="amt">{{ formatUnits(deposit) }} {{ symbol }}</b> into it</span></li>
              <li><i class="sq" :style="{ background: merchant.color }" /><span>Let <b>{{ merchant.name }}</b> take up to <b class="amt">{{ formatUnits(plan.price) }} {{ symbol }}</b> / {{ formatInterval(plan.interval) }}</span></li>
            </ol>
            <dl class="totals">
              <div v-if="!own"><dt>ADA locked in the wallet <span class="c-dim">(back when you close it)</span></dt><dd>{{ ada(allowance.costs.accountLovelace) }} ADA</dd></div>
              <div><dt>Network fee</dt><dd>≈ {{ ada(allowance.costs.fee) }} ADA</dd></div>
              <div v-if="mode === 'live' && wallet.connected.value"><dt>Your wallet holds</dt><dd :class="{ warn: short }">{{ formatUnits(walletTokens) }} {{ symbol }}</dd></div>
            </dl>
          </div>

          <p v-if="already" class="note note--warn">This wallet is already subscribed to this plan.</p>

          <div v-if="short" class="faucet">
            <button class="btn btn--line btn--sm" :disabled="busy" @click="getTestTokens">Get 100 test {{ symbol }}</button>
            <small class="c-dim">Testnet only: anyone may mint {{ symbol }}.</small>
          </div>

          <div class="cta">
            <button v-if="canAct" class="btn btn--solid btn--lg" :disabled="busy || already" @click="subscribe">
              {{ busy ? 'Waiting…' : mode === 'sandbox' ? 'Subscribe in the sandbox' : 'Sign and subscribe' }} <ArrowRight v-if="!busy" :stroke-width="1.5" />
            </button>
            <template v-else>
              <WalletButton />
              <button class="btn btn--ghost" @click="setMode('sandbox')">or try it without a wallet</button>
            </template>
          </div>
          <p v-if="mode === 'sandbox' && hasLive" class="c-dim small">Simulated. <button class="link under" @click="setMode('live')">Switch to live</button> to sign a real transaction on {{ network.label }}.</p>
          <p v-if="error" class="err">{{ error }}</p>
        </template>

        <div v-else class="done">
          <span class="done__icon"><Check :size="20" :stroke-width="2" /></span>
          <h2 class="h-md">You’re subscribed</h2>
          <p class="c-muted">{{ merchant.name }} can now take <span class="amt">{{ formatUnits(plan.price) }} {{ symbol }}</span> / {{ formatInterval(plan.interval) }} from your wallet. The first charge can happen right away.</p>
          <RouterLink to="/wallet" class="btn btn--solid">Open my wallet <ArrowRight :stroke-width="1.5" /></RouterLink>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.actions { flex-wrap: wrap; }
.actions .on { color: var(--fg); background: var(--active); }
.back { display: inline-block; margin-bottom: 14px; font-size: 12px; }
.back:hover { color: var(--fg); }
.grid { display: grid; grid-template-columns: 1.1fr 1fr; gap: 56px; align-items: start; }
.summary { display: grid; gap: 28px; }
.price { display: flex; align-items: baseline; gap: 12px; }
.price__num { font-size: 64px; letter-spacing: -0.045em; line-height: 1; }
.promises { display: grid; border-top: 1px solid var(--line); }
.promises li { display: grid; grid-template-columns: 24px 1fr; gap: 16px; align-items: center; padding: 14px 0; border-bottom: 1px solid var(--line); }
.promises div { display: grid; gap: 1px; }
.promises b { font-weight: 500; }
.new { color: var(--g1); }
.new summary { cursor: pointer; color: var(--g1); }
.new summary:hover { color: var(--fg); }
.new ol { display: grid; gap: 10px; margin: 14px 0; padding-left: 18px; list-style: decimal; line-height: 1.55; }
.new b { color: var(--fg); font-weight: 500; }
.new a { color: var(--fg); text-decoration: underline; text-underline-offset: 3px; white-space: nowrap; }
.pay { display: grid; gap: 26px; padding: 26px; position: sticky; top: calc(var(--nav-h) + 16px); }
.stepper { display: flex; align-items: center; gap: 14px; }
.stepper__val { font-size: 22px; letter-spacing: -0.02em; min-width: 120px; text-align: center; }
.sign { display: grid; gap: 12px; }
.sign ol { display: grid; gap: 10px; }
.sign li { display: grid; grid-template-columns: 8px 1fr; gap: 12px; align-items: baseline; line-height: 1.5; }
.sign b { font-weight: 500; }
.totals { display: grid; margin-top: 4px; }
.totals div { display: flex; justify-content: space-between; gap: 16px; padding: 9px 0; border-top: 1px solid var(--line); font-size: 12px; }
.totals dt { color: var(--g1); }
.warn { color: var(--c-warn); }
.cta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.faucet { display: flex; align-items: center; gap: 12px; }
.small { font-size: 12px; }
.under { text-decoration: underline; text-underline-offset: 3px; }
.done { display: grid; gap: 12px; justify-items: start; }
.done__icon { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 8px; color: var(--c-token); background: rgba(34, 197, 94, .1); animation: pop 400ms var(--ease); }
@keyframes pop { from { transform: scale(.6); opacity: 0; } }
@media (max-width: 860px) {
  .grid { grid-template-columns: 1fr; gap: 32px; }
  .pay { position: static; padding: 20px; }
  .price__num { font-size: 48px; }
}
</style>
