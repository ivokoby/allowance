<script setup lang="ts">
import { computed } from 'vue'
import { ExternalLink } from 'lucide-vue-next'
import { blueprint, allowanceValidators } from '@/chain/blueprint'
import { deployment } from '@/chain/deployment'
import { network, blockfrostProjectId } from '@/config'

const ours = allowanceValidators()
const short = (title: string) => title.split('.').slice(0, 2).join('.')
const policy = (id: string) => `${network.explorer}/tokenPolicy/${id}`
const address = (a: string) => `${network.explorer}/address/${a}`

/** What the merchant's charging service could try, and what stops it. */
const attempts = [
  { try: 'Charge more than the price in one period', stop: 'token_period_limit' },
  { try: 'Charge twice in the same period', stop: 'token_period_limit (it records what was charged this period)' },
  { try: 'Collect several missed periods at once', stop: 'token_period_limit (a missed period is gone)' },
  { try: 'Fake the date to charge early or late', stop: 'the network: a transaction is only valid inside its time window' },
  { try: 'Send the money to another address', stop: 'full_recipient_allow_list' },
  { try: 'Take ADA or other tokens from the wallet', stop: 'token_period_limit' },
  { try: 'Close the subscriber’s wallet', stop: 'the smart wallet: only the subscriber (admin) can' },
]

const live = computed(() => {
  if (!deployment) return []
  const d = deployment
  const s = d.scripts ?? {}
  return [
    { what: 'Test stablecoin tUSD (policy)', value: d.token.policyId, href: policy(d.token.policyId) },
    s.settingsPolicy && { what: `${d.merchant.name} Settings (policy)`, value: s.settingsPolicy, href: policy(s.settingsPolicy) },
    d.merchant.settingsAddress && { what: `${d.merchant.name} Settings (script address)`, value: d.merchant.settingsAddress, href: address(d.merchant.settingsAddress) },
    s.directoryAddress && { what: 'Shop directory (nobody can spend from it)', value: s.directoryAddress, href: address(s.directoryAddress) },
    s.demoLiveWallet && { what: 'A live subscription wallet (script address)', value: s.demoLiveWallet, href: address(s.demoLiveWallet) },
  ].filter((x): x is { what: string; value: string; href: string } => !!x)
})
</script>

<template>
  <div class="wrap page">
    <div class="page-head">
      <div>
        <p class="label"><i class="sq" style="background: var(--c-rule)" />How it’s secured</p>
        <h1 class="h-lg">The chain says no, <span class="it">not the merchant</span></h1>
      </div>
      <span class="label">{{ network.label }} · chain data via {{ blockfrostProjectId ? 'Blockfrost' : 'Koios (public)' }}</span>
    </div>

    <p class="lede intro">
      Each subscription is a smart wallet the subscriber owns, with rules attached. A charge is a transaction that asks to move money out of it; every rule
      runs, and if any says no the transaction is invalid and never lands. The merchant’s automatic charging service only proposes charges, so even a hacked
      server cannot take more than the rules allow.
    </p>

    <section class="section">
      <div class="section-title"><h2 class="h-md">What the charging service cannot do</h2><span class="label">each one is an attack in the test suite</span></div>
      <table class="table">
        <thead><tr><th>If it tries to…</th><th>Stopped by</th></tr></thead>
        <tbody>
          <tr v-for="a in attempts" :key="a.try">
            <td>{{ a.try }}</td>
            <td class="c-muted"><span class="tagline"><i class="sq" style="background: var(--c-rule)" />{{ a.stop }}</span></td>
          </tr>
        </tbody>
      </table>
      <p class="note note--rule after">
        Dates come from the chain, not from the server: each transaction carries a validity window, and nodes only accept it while the real chain time is
        inside it. The rule also requires that window to fit inside one billing period. If the service goes down, the subscriber loses nothing; the merchant
        simply misses that period.
      </p>
    </section>

    <section class="section">
      <div class="section-title">
        <h2 class="h-md">The rules on every wallet</h2>
        <span class="label" v-if="blueprint">{{ blueprint.preamble.compiler?.name }} {{ blueprint.preamble.compiler?.version }} · Plutus {{ blueprint.preamble.plutusVersion }}</span>
      </div>
      <table class="table">
        <thead><tr><th>Rule</th><th>From</th><th>What it enforces</th></tr></thead>
        <tbody>
          <tr><td><code>token_period_limit</code></td><td class="c-muted">Allowance (ours)</td><td class="c-muted">At most the price per period, counted from the subscription start; nothing else may leave.</td></tr>
          <tr><td><code>full_recipient_allow_list</code></td><td class="c-muted">contracts-library</td><td class="c-muted">Every output of a charge goes to the merchant’s address.</td></tr>
          <tr><td><code>asset_deposit_allow_list</code></td><td class="c-muted">contracts-library</td><td class="c-muted">Only the plan’s token can be deposited, so nobody can stuff the wallet with junk.</td></tr>
          <tr><td><code>admin</code> = subscriber</td><td class="c-muted">smart wallet</td><td class="c-muted">Only the subscriber can cancel and take everything back.</td></tr>
        </tbody>
      </table>
      <table v-if="ours.length" class="table hashes">
        <thead><tr><th>Our validator</th><th>Parameters (set per subscription)</th><th>Hash before parameters</th></tr></thead>
        <tbody>
          <tr v-for="v in ours" :key="v.hash">
            <td><code>{{ short(v.title) }}</code></td>
            <td class="c-muted">{{ (v.parameters ?? []).map((p) => p.title).join(', ') || '—' }}</td>
            <td class="mono c-dim">{{ v.hash }}</td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="section">
      <div class="section-title"><h2 class="h-md">Live on {{ network.label }}</h2><span class="label">check them in the explorer</span></div>
      <p v-if="!live.length" class="note">No deployment for this network yet.</p>
      <table v-else class="table">
        <tbody>
          <tr v-for="r in live" :key="r.value">
            <td>{{ r.what }}</td>
            <td class="mono c-dim"><a :href="r.href" target="_blank" rel="noopener" class="ext">{{ r.value }} <ExternalLink :size="12" :stroke-width="1.5" /></a></td>
          </tr>
        </tbody>
      </table>
    </section>
  </div>
</template>

<style scoped>
.intro { margin-bottom: 8px; max-width: 760px; }
code { color: var(--fg); }
.after { margin-top: 20px; max-width: 760px; }
.hashes { margin-top: 24px; }
.ext { display: inline-flex; align-items: center; gap: 6px; word-break: break-all; }
.ext:hover { color: var(--fg); }
@media (max-width: 860px) {
  .table { display: block; overflow-x: auto; }
}
</style>
