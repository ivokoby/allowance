<script setup lang="ts">
/**
 * A history of what happened to accounts, read from the chain: each charge
 * with its on-chain receipt (row and period), deposits, withdrawals and
 * permissions given or removed. Exports to CSV for bookkeeping.
 */
import { computed, ref } from 'vue'
import { ArrowUpRight, Download } from 'lucide-vue-next'
import { allowance, mode, type LedgerEvent } from '@/services'
import { downloadCsv, formatAgo, formatDate, formatUnits, shortHash } from '@/lib/format'
import { explorerTx } from '@/config'
import { useNow } from '@/lib/useNow'

const props = withDefaults(
  defineProps<{
    events: LedgerEvent[]
    /** Written from the payer's side ("Charged by …") or the payee's ("Payment from …"). */
    side?: 'payer' | 'payee'
    limit?: number
    file?: string
    empty?: string
  }>(),
  { side: 'payer', limit: 8, file: 'allowance-activity.csv', empty: 'Nothing yet.' },
)

const now = useNow(20_000)
const all = ref(false)
const shown = computed(() => (all.value ? props.events : props.events.slice(0, props.limit)))
const symbol = computed(() => allowance.token.symbol)

function rowOf(e: LedgerEvent) {
  return allowance
    .accounts()
    .find((a) => a.id === e.accountId)
    ?.rows.find((r) => r.label === e.label)
}
const titleOf = (e: LedgerEvent) => rowOf(e)?.title ?? allowance.plans().find((p) => p.id === e.label || p.id.endsWith('.' + e.label))?.title ?? e.label ?? ''
const payeeOf = (e: LedgerEvent) => rowOf(e)?.payee ?? allowance.merchants().find((m) => m.payoutAddress === e.recipient)?.name ?? 'the payee'

function describe(e: LedgerEvent): { title: string; sub: string; sign: '' | '+' | '−'; color: string } {
  const account = `wallet ${shortHash(e.accountId, 6, 0)}`
  switch (e.kind) {
    case 'charge':
      return {
        title: props.side === 'payee' ? `Payment from ${account}` : `Charged by ${payeeOf(e)}`,
        sub: `${titleOf(e)}${e.period ? ` · period to ${formatDate(e.period)}` : ''}`,
        sign: props.side === 'payee' ? '+' : '−',
        color: 'var(--c-mint)',
      }
    case 'deposit':
      return { title: 'Funds added', sub: 'by the owner or a sponsor', sign: '+', color: 'var(--c-token)' }
    case 'withdraw':
      return { title: 'Withdrawn', sub: 'back to the owner', sign: '−', color: 'var(--g1)' }
    case 'open':
      return { title: 'Wallet opened', sub: 'first deposit', sign: '+', color: 'var(--c-token)' }
    case 'close':
      return { title: 'Wallet closed', sub: 'everything returned to the owner', sign: '−', color: 'var(--g1)' }
    case 'grant':
      return { title: `Allowance given`, sub: titleOf(e), sign: '', color: 'var(--c-sub)' }
    case 'revoke':
      return { title: `Allowance removed`, sub: titleOf(e), sign: '', color: 'var(--c-warn)' }
  }
}

function exportCsv() {
  downloadCsv(
    props.file,
    ['time_utc', 'event', 'account', 'allowance', 'period_end_utc', 'amount', 'token', 'paid_to', 'transaction'],
    props.events.map((e) => [
      new Date(e.at).toISOString(),
      e.kind,
      e.accountId,
      e.label ?? '',
      e.period ? new Date(e.period).toISOString() : '',
      e.amount === undefined ? '' : formatUnits(e.amount, allowance.token.decimals, 6).replace(/,/g, ''),
      e.amount === undefined ? '' : symbol.value,
      e.recipient ?? '',
      e.txHash,
    ]),
  )
}
</script>

<template>
  <div class="activity">
    <div class="activity__bar">
      <slot name="title" />
      <button v-if="events.length" class="btn btn--ghost btn--sm" @click="exportCsv"><Download :stroke-width="1.5" /> Export CSV</button>
    </div>
    <p v-if="!events.length" class="c-dim">{{ empty }}</p>
    <ul class="activity__list">
      <li v-for="e in shown" :key="e.id" class="act">
        <template v-for="d in [describe(e)]" :key="e.id">
          <i class="sq" :style="{ background: d.color }" />
          <div class="act__text">
            <span>{{ d.title }}</span>
            <span class="c-dim act__sub">{{ d.sub }}</span>
          </div>
          <span v-if="e.amount !== undefined && d.sign" class="act__amt" :class="{ amt: d.sign === '+' }">{{ d.sign }}{{ formatUnits(e.amount) }} {{ symbol }}</span>
          <span v-else />
          <span class="c-dim act__when" :title="new Date(e.at).toLocaleString()">{{ formatAgo(e.at, now) }}</span>
          <a v-if="mode === 'live'" :href="explorerTx(e.txHash)" target="_blank" rel="noopener" class="link act__tx" :aria-label="`Transaction ${e.txHash}`">
            <span class="mono">{{ shortHash(e.txHash, 6, 4) }}</span> <ArrowUpRight :size="12" :stroke-width="1.5" />
          </a>
          <span v-else class="c-dim mono act__tx">simulated</span>
        </template>
      </li>
    </ul>
    <button v-if="events.length > limit" class="btn btn--ghost btn--sm more" @click="all = !all">{{ all ? 'Show less' : `Show all ${events.length}` }}</button>
  </div>
</template>

<style scoped>
.activity__bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; min-height: 28px; }
.activity__list { border-top: 1px solid var(--line); }
.act { display: grid; grid-template-columns: 8px minmax(0, 1.6fr) auto 96px 120px; align-items: center; gap: 14px; padding: 12px 0; border-bottom: 1px solid var(--line); }
.act__text { display: flex; flex-direction: column; min-width: 0; }
.act__sub { font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.act__amt { white-space: nowrap; }
.act__when { font-size: 12px; text-align: right; white-space: nowrap; }
.act__tx { font-size: 12px; justify-content: flex-end; }
.more { margin-top: 10px; }
@media (max-width: 860px) {
  .act { grid-template-columns: 8px minmax(0, 1fr) auto; row-gap: 2px; }
  .act__when { grid-column: 2; text-align: left; }
  .act__tx { grid-column: 3; }
}
</style>
