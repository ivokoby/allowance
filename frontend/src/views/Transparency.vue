<script setup lang="ts">
/**
 * How it is secured: what a spender could try and what stops it, with buttons
 * that run each attack against the contract; what Allowance does not protect
 * against; and every address and hash, to check in an explorer.
 */
import { computed, ref } from 'vue'
import { ArrowUpRight, Check, Copy, Play } from 'lucide-vue-next'
import { blueprint } from '@/chain/blueprint'
import { deployment } from '@/chain/deployment'
import { explorerAddress, explorerPolicy, explorerTx, network, repoFile } from '@/config'
import { allowance, mode, type AttackKind, type Verdict } from '@/services'
import { formatInterval, formatUnits } from '@/lib/format'
import { availableNow } from '@/lib/period'
import ChainVerdict from '@/components/ChainVerdict.vue'

const symbol = computed(() => allowance.token.symbol)

/**
 * The allowance the attacks are tried on: one that still has something left
 * this period, so that the only thing wrong with each attack is the attack.
 * Long periods first: a period about to end leaves no time to build anything.
 */
const target = computed(() => {
  const now = Date.now()
  const rows = [allowance.account(), ...allowance.accounts()]
    .filter((a) => !!a)
    .flatMap((a) => a.rows.map((row) => ({ row, balance: a.balance, left: availableNow({ anchor: row.anchor, interval: row.interval, maxSpend: row.maxSpend }, row.state, Math.max(now, row.anchor)) })))
  const usable = rows.filter((r) => r.left > 0n && r.balance >= r.left).sort((x, y) => y.row.interval - x.row.interval)
  return (usable[0] ?? rows[0])?.row
})

const attacks: { kind: AttackKind; title: string; body: string }[] = [
  { kind: 'valid', title: 'First, a charge that follows the rules', body: 'The control: inside the limit, right address, right key.' },
  { kind: 'over', title: 'Charge more than the limit', body: 'Ask for the price plus what is left of this period.' },
  { kind: 'elsewhere', title: 'Send the money somewhere else', body: 'A valid amount, paid to an address the allowance does not name.' },
  { kind: 'stranger', title: 'Charge with the wrong key', body: 'A valid charge, signed by a key that is not allowed to charge.' },
  { kind: 'ada', title: 'Take ADA with the payment', body: 'A valid charge that also removes 0.1 ADA from the wallet.' },
]

const verdict = ref<Verdict | null>(null)
const running = ref<AttackKind | ''>('')
const error = ref('')
const ran = ref<Partial<Record<AttackKind, boolean>>>({})
async function run(kind: AttackKind) {
  if (!target.value) return
  running.value = kind
  verdict.value = null
  error.value = ''
  try {
    verdict.value = await allowance.attempt(target.value.id, kind)
    ran.value[kind] = kind === 'valid' ? !verdict.value.refused : verdict.value.refused
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'The transaction could not be built'
  } finally {
    running.value = ''
  }
}

/** Attacks the test suite covers that cannot be shown with one click. */
const more = [
  { try: 'Charge twice in the same period', stop: 'the rule keeps what was charged this period in the wallet’s own state' },
  { try: 'Collect several missed periods at once', stop: 'a missed period is gone: the limit never adds up' },
  { try: 'Fake the date to charge early', stop: 'the network only accepts a transaction inside its validity window, and the rule requires that window to fit in one period' },
  { try: 'Change the limits, or another allowance, while charging', stop: 'a charge may only change its own row’s counters; everything else must come back identical' },
  { try: 'Drain or close someone’s wallet', stop: 'only the owner’s key can withdraw, change allowances or close' },
  { try: 'Stuff a wallet with junk tokens to lock it', stop: 'a deposit by someone else may only add ADA or a token one of the allowances is in' },
]

const limits = [
  { what: 'A merchant you approved charges every period until you cancel', why: 'That is what a subscription is. One signature stops it, and what was not charged never leaves your wallet.' },
  { what: 'Whether the service is delivered', why: 'The chain enforces the payment limits, not the product. There are no chargebacks.' },
  { what: 'Your own key', why: 'Whoever holds the owner’s key controls the wallet, as with any wallet.' },
  { what: 'The token itself', why: 'tUSD is a test token anyone can mint. On mainnet the stablecoin’s issuer keeps the powers it has everywhere else.' },
  { what: 'Bugs nobody has found yet', why: 'The contracts are tested but not audited, and they build on a pre-release of contracts-library.' },
]

const live = computed(() => {
  const d = deployment
  if (!d) return []
  const s = d.scripts ?? {}
  const t = d.transactions ?? {}
  return [
    s.accountAddress && { what: 'Every wallet lives at this address', value: s.accountAddress, href: explorerAddress(s.accountAddress) },
    s.accountPolicy && { what: 'Account contract (script hash and policy)', value: s.accountPolicy, href: explorerPolicy(s.accountPolicy) },
    s.allowancesRule && { what: 'Allowances rule (script hash)', value: s.allowancesRule, href: t.registerAllowancesRule ? explorerTx(t.registerAllowancesRule) : '' },
    s.referenceAddress && { what: 'Published scripts (nobody can spend from here)', value: s.referenceAddress, href: explorerAddress(s.referenceAddress) },
    { what: `Test stablecoin ${d.token.symbol} (policy)`, value: d.token.policyId, href: explorerPolicy(d.token.policyId) },
    d.merchant.settingsPolicy && { what: `${d.merchant.name}: who may charge (policy)`, value: d.merchant.settingsPolicy, href: explorerPolicy(d.merchant.settingsPolicy) },
    { what: `${d.merchant.name}: where it is paid`, value: d.merchant.address, href: explorerAddress(d.merchant.address) },
    s.directoryAddress && { what: 'Shop directory', value: s.directoryAddress, href: explorerAddress(s.directoryAddress) },
  ].filter((x): x is { what: string; value: string; href: string } => !!x)
})

const copied = ref('')
async function copy(value: string) {
  await navigator.clipboard.writeText(value)
  copied.value = value
  setTimeout(() => (copied.value = ''), 1200)
}

const sources = [
  { label: 'The specification', path: 'spec/allowance.md' },
  { label: 'Account contract', path: 'on-chain/validators/account.ak' },
  { label: 'Allowances rule', path: 'on-chain/validators/allowances.ak' },
  { label: 'Attack tests (163 in total)', path: 'on-chain/lib/allowance/table.test.ak' },
  { label: 'End-to-end test on a devnet', path: 'off-chain/src/allowance.integration.test.ts' },
]
</script>

<template>
  <div class="wrap page">
    <div class="page-head">
      <div>
        <p class="label"><i class="sq" style="background: var(--c-rule)" />How it’s secured</p>
        <h1 class="h-lg">The chain says no, <span class="it">not the merchant</span></h1>
        <p class="c-dim lead">A charge is a transaction that asks to take money out of your wallet. The contract checks it. If it breaks a limit, it is not a valid transaction and it never lands.</p>
      </div>
    </div>

    <section class="section try">
      <div>
        <div class="section-title"><h2 class="h-md">Try to break it</h2><span class="label">{{ mode === 'live' ? `real transactions, built from ${network.label}’s current state` : 'simulated in the sandbox' }}</span></div>
        <p v-if="target" class="c-dim target">
          Target: <b>{{ target.title }}</b>, <span class="amt">{{ formatUnits(target.maxSpend) }} {{ symbol }}</span> / {{ formatInterval(target.interval) }}, paid only to {{ target.payee }}.
          Each attack is built as a real transaction and the contract is run on it, the way a node does before accepting one. Nothing is signed.
        </p>
        <p v-else class="c-dim target">Reading the chain for a wallet to try this on…</p>
        <ul class="attacks">
          <li v-for="a in attacks" :key="a.kind">
            <div>
              <b>{{ a.title }}</b>
              <span class="c-dim">{{ a.body }}</span>
            </div>
            <span v-if="ran[a.kind]" class="badge" :class="a.kind === 'valid' ? 'badge--live' : 'badge--warn'">{{ a.kind === 'valid' ? 'accepted' : 'refused' }}</span>
            <button class="btn btn--line btn--sm" :disabled="!target || !!running" @click="run(a.kind)"><Play :stroke-width="1.5" /> {{ running === a.kind ? 'Running…' : a.kind === 'valid' ? 'Run it' : 'Run this attack' }}</button>
          </li>
        </ul>
      </div>
      <div class="try__out">
        <ChainVerdict :verdict="verdict" :busy="!!running" :symbol="symbol" :error="error" />
        <p v-if="!verdict && !running && !error" class="card hint c-dim">Run an attack. The rule’s answer shows up here.</p>
      </div>
    </section>

    <section class="section">
      <div class="section-title"><h2 class="h-md">Also refused</h2><span class="label">each one is a test in the suite</span></div>
      <table class="table table--stack">
        <thead><tr><th>If a spender tries to…</th><th>Stopped because</th></tr></thead>
        <tbody>
          <tr v-for="a in more" :key="a.try">
            <td>{{ a.try }}</td>
            <td class="c-muted"><span class="tagline"><i class="sq" style="background: var(--c-rule)" />{{ a.stop }}</span></td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="section">
      <div class="section-title"><h2 class="h-md">What it does not protect</h2><span class="label">known limits</span></div>
      <table class="table table--stack">
        <tbody>
          <tr v-for="l in limits" :key="l.what">
            <td><span class="tagline"><i class="sq" style="background: var(--c-queue)" />{{ l.what }}</span></td>
            <td class="c-muted">{{ l.why }}</td>
          </tr>
        </tbody>
      </table>
      <p class="note after">
        If the collector or this website goes down, nobody loses anything: the merchant misses a period and the screens show what was last read. Your wallet
        is on the chain, and any Cardano tool can close it with your key.
      </p>
    </section>

    <section class="section">
      <div class="section-title">
        <h2 class="h-md">Live on {{ network.label }}</h2>
        <span class="label" v-if="blueprint">{{ blueprint.preamble.compiler?.name }} {{ blueprint.preamble.compiler?.version }} · Plutus {{ blueprint.preamble.plutusVersion }}</span>
      </div>
      <p v-if="!live.length" class="note">No deployment for this network yet.</p>
      <ul v-else class="hashes">
        <li v-for="r in live" :key="r.what">
          <span>{{ r.what }}</span>
          <code class="c-dim">{{ r.value }}</code>
          <span class="hashes__acts">
            <button class="btn btn--ghost btn--sm" :aria-label="`Copy ${r.what}`" @click="copy(r.value)"><component :is="copied === r.value ? Check : Copy" :stroke-width="1.5" /></button>
            <a v-if="r.href" :href="r.href" target="_blank" rel="noopener" class="btn btn--ghost btn--sm" :aria-label="`${r.what} in the explorer`"><ArrowUpRight :stroke-width="1.5" /></a>
          </span>
        </li>
      </ul>
      <p class="c-dim two">Two scripts hold every wallet: one contract and one rule, the same for everyone. They are published once and each transaction points at them.</p>
    </section>

    <section class="section">
      <div class="section-title"><h2 class="h-md">Read the source</h2></div>
      <ul class="sources">
        <li v-for="s in sources" :key="s.path">
          <a :href="repoFile(s.path)" target="_blank" rel="noopener" class="link">{{ s.label }} <ArrowUpRight :size="12" :stroke-width="1.5" /></a>
          <code class="c-dim">{{ s.path }}</code>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.lead { margin-top: 10px; max-width: 640px; line-height: 1.6; }
.try { display: grid; grid-template-columns: 1.1fr 1fr; gap: 48px; align-items: start; }
.target { margin-bottom: 14px; max-width: 560px; }
.target b { color: var(--fg); font-weight: 500; }
.attacks { display: grid; border-top: 1px solid var(--line); }
.attacks li { display: grid; grid-template-columns: 1fr auto auto; gap: 12px; align-items: center; padding: 14px 0; border-bottom: 1px solid var(--line); }
.attacks div { display: grid; gap: 1px; }
.attacks b { font-weight: 500; }
.try__out { position: sticky; top: calc(var(--nav-h) + 16px); }
.hint { padding: 40px 20px; text-align: center; border-style: dashed; }
.after { margin-top: 20px; max-width: 760px; }
.hashes { display: grid; border-top: 1px solid var(--line); }
.hashes li { display: grid; grid-template-columns: 300px 1fr auto; gap: 16px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); }
.hashes code { word-break: break-all; }
.hashes__acts { display: inline-flex; }
.two { margin-top: 16px; max-width: 640px; }
.sources { display: grid; border-top: 1px solid var(--line); max-width: 760px; }
.sources li { display: flex; justify-content: space-between; gap: 16px; padding: 11px 0; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
@media (max-width: 860px) {
  .try { grid-template-columns: 1fr; gap: 24px; }
  .try__out { position: static; }
  .attacks li { grid-template-columns: 1fr auto; }
  .attacks li .badge { grid-row: 2; justify-self: start; }
  .hashes li { grid-template-columns: 1fr auto; gap: 4px 12px; }
  .hashes li > span:first-child { grid-column: 1 / -1; }
}
</style>
