<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { ArrowRight, Check, Plus, Trash2 } from 'lucide-vue-next'
import { allowance, mode } from '@/services'
import { useWallet } from '@/wallet/useWallet'
import WalletButton from '@/components/WalletButton.vue'
import { formatInterval, parseUnits as units, shortHash } from '@/lib/format'
import { explorerTx } from '@/config'

const router = useRouter()
const wallet = useWallet()

const PERIODS = [
  { label: '5 minutes (demo)', ms: 5 * 60_000 },
  { label: '1 day', ms: 86_400_000 },
  { label: '1 week', ms: 7 * 86_400_000 },
  { label: '30 days', ms: 30 * 86_400_000 },
]

interface Draft { title: string; description: string; price: string; interval: number; periods: number }
const blank = (): Draft => ({ title: '', description: '', price: '10', interval: PERIODS[3]!.ms, periods: 3 })

const name = ref('')
const drafts = reactive<Draft[]>([blank()])
const busy = ref(false)
const error = ref('')
const done = ref<{ merchantId: string; txHash: string } | null>(null)

const existing = computed(() => allowance.ownMerchant())

const problem = computed(() => {
  if (!name.value.trim()) return 'Give your shop a name.'
  if (name.value.trim().length > 40) return 'Keep the name under 40 characters.'
  for (const [i, d] of drafts.entries()) {
    if (!d.title.trim()) return `Plan ${i + 1} needs a title.`
    if (d.title.length > 60 || d.description.length > 120) return `Plan ${i + 1}: title up to 60 and description up to 120 characters.`
    if (units(d.price) === null) return `Plan ${i + 1}: the price must be a positive amount, like 10 or 2.5.`
  }
  return ''
})

async function launch() {
  if (problem.value) {
    error.value = problem.value
    return
  }
  busy.value = true
  error.value = ''
  try {
    const { merchant, txHash } = await allowance.createMerchant(
      name.value,
      drafts.map((d) => ({ title: d.title, description: d.description, price: units(d.price)!, interval: d.interval, suggestedPeriods: d.periods })),
    )
    done.value = { merchantId: merchant.id, txHash }
  } catch (e) {
    error.value = e instanceof Error ? e.message.split('. ')[0]! : 'Could not open the shop'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="wrap page">
    <div class="page-head">
      <div>
        <p class="label"><i class="sq" style="background: var(--c-merchant)" />For merchants</p>
        <h1 class="h-lg">Open your <span class="it">shop</span></h1>
      </div>
    </div>

    <div class="grid">
      <section class="intro">
        <p class="c-muted">
          One transaction, signed by your wallet, makes your key the one that decides who may charge for you and publishes your plans on chain, where
          anyone can find them and subscribe. No account, no bank, no card network.
        </p>
        <ol class="how">
          <li><span class="tagline"><i class="sq" style="background: var(--c-merchant)" />Settings</span><span class="c-muted">your key charges, and can add a collector’s key later</span></li>
          <li><span class="tagline"><i class="sq" style="background: var(--c-rule)" />Directory</span><span class="c-muted">your plans, readable by any app, signed by your key</span></li>
          <li><span class="tagline"><i class="sq" style="background: var(--c-token)" />Payouts</span><span class="c-muted">every charge goes to this wallet’s address</span></li>
        </ol>
        <p class="note">About 4 ADA stays with the plans in the directory and 2 ADA with your Settings. A charge costs about 0.41 ADA in network fees, whatever the amount.</p>
      </section>

      <section class="form">
        <div v-if="done" class="done">
          <Check :size="20" :stroke-width="1.5" style="color: var(--c-token)" />
          <h2 class="h-md">{{ name }} is open</h2>
          <p class="c-muted">
            <template v-if="mode === 'live'">
              Submitted in <a :href="explorerTx(done.txHash)" target="_blank" rel="noopener" class="mono">{{ shortHash(done.txHash) }}</a>.
              It shows up for everyone in about 20 seconds.
            </template>
            <template v-else>Simulated in the sandbox: your shop and its plans are in this browser only.</template>
          </p>
          <button class="btn btn--solid" @click="router.push(`/merchant/${done.merchantId}`)">Go to my dashboard <ArrowRight :stroke-width="1.5" /></button>
        </div>

        <template v-else>
          <p v-if="existing" class="note note--warn">
            This wallet already runs <RouterLink :to="`/merchant/${existing.id}`">{{ existing.name }}</RouterLink>. Opening another shop starts a new one with its own plans.
          </p>

          <label class="field">
            <span>Shop name</span>
            <input v-model="name" class="input input--num" maxlength="40" placeholder="Atlas API" />
          </label>

          <div v-for="(d, i) in drafts" :key="i" class="plan">
            <div class="plan__head">
              <span class="label">Plan {{ i + 1 }}</span>
              <button v-if="drafts.length > 1" class="btn btn--ghost btn--sm" aria-label="Remove this plan" @click="drafts.splice(i, 1)"><Trash2 :stroke-width="1.5" /></button>
            </div>
            <label class="field"><span>Title</span><input v-model="d.title" class="input" maxlength="60" placeholder="Weekly API quota" /></label>
            <label class="field"><span>What it includes</span><input v-model="d.description" class="input" maxlength="120" placeholder="Up to 10,000 requests, settled every week." /></label>
            <div class="row">
              <label class="field"><span>Price (tUSD)</span><input v-model="d.price" class="input" inputmode="decimal" /></label>
              <label class="field">
                <span>Per</span>
                <select v-model.number="d.interval" class="input">
                  <option v-for="p in PERIODS" :key="p.ms" :value="p.ms">{{ p.label }}</option>
                </select>
              </label>
              <label class="field"><span>Suggest pre-funding</span><input v-model.number="d.periods" class="input" type="number" min="1" max="24" /></label>
            </div>
            <small class="c-dim">Subscribers allow at most <span class="amt">{{ d.price || '0' }} tUSD</span> / {{ formatInterval(d.interval) }}. The chain enforces it.</small>
          </div>

          <button v-if="drafts.length < 4" class="btn btn--line btn--sm add" @click="drafts.push(blank())"><Plus :stroke-width="1.5" /> Add a plan</button>

          <div class="cta">
            <button v-if="wallet.connected.value || mode === 'sandbox'" class="btn btn--solid btn--lg" :disabled="busy" @click="launch">
              {{ busy ? 'Waiting…' : mode === 'sandbox' ? 'Open the shop in the sandbox' : 'Sign and open the shop' }} <ArrowRight v-if="!busy" :stroke-width="1.5" />
            </button>
            <template v-else>
              <WalletButton />
              <span class="c-dim">Connect the wallet that will receive payments.</span>
            </template>
          </div>
          <p v-if="error" class="err">{{ error }}</p>
        </template>
      </section>
    </div>
  </div>
</template>

<style scoped>
.grid { display: grid; grid-template-columns: 1fr 1.15fr; gap: 64px; align-items: start; }
.intro { display: grid; gap: 24px; }
.how li { display: grid; grid-template-columns: 140px 1fr; gap: 16px; padding: 10px 0; border-bottom: 1px solid var(--line); }
.how li:first-child { border-top: 1px solid var(--line); }
.form { display: grid; gap: 28px; padding-left: 40px; border-left: 1px solid var(--line); }
.plan { display: grid; gap: 14px; padding-top: 18px; border-top: 1px solid var(--line); }
.plan__head { display: flex; justify-content: space-between; align-items: center; }
.row { display: grid; grid-template-columns: 1fr 1.2fr 1fr; gap: 16px; }
select.input { appearance: none; cursor: pointer; }
select.input option { background: var(--bg); color: var(--fg); }
.add { justify-self: start; }
.cta { display: flex; align-items: center; gap: 14px; }
.done { display: grid; gap: 12px; justify-items: start; }
.done a { color: var(--fg); text-decoration: underline; text-underline-offset: 3px; }
@media (max-width: 860px) {
  .grid { grid-template-columns: 1fr; gap: 40px; }
  .form { padding-left: 0; border-left: 0; padding-top: 28px; border-top: 1px solid var(--line); }
  .row { grid-template-columns: 1fr; }
  .how li { grid-template-columns: 1fr; gap: 4px; }
}
</style>
