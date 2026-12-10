<script setup lang="ts">
/**
 * One allowance of a wallet: who may charge, how much per period, how much of
 * this period is used, and when the next charge can happen.
 */
import { computed } from 'vue'
import PixelIcon from './PixelIcon.vue'
import PeriodMeter from './PeriodMeter.vue'
import { GLYPHS } from '@/lib/pixel'
import { availableNow, periodEnd, spentThisPeriod } from '@/lib/period'
import { formatCountdown, formatInterval, formatUnits } from '@/lib/format'
import type { Row } from '@/services'

const props = defineProps<{ row: Row; balance: bigint; now: number; symbol: string }>()

const view = computed(() => {
  const r = props.row
  const t = Math.max(props.now, r.anchor)
  const p = { anchor: r.anchor, interval: r.interval, maxSpend: r.maxSpend }
  const spent = spentThisPeriod(p, r.state, t)
  const left = availableNow(p, r.state, t)
  const resetsIn = periodEnd(r.anchor, r.interval, t) - props.now
  const short = r.kind === 'subscription' && props.balance < r.maxSpend
  const due = r.kind === 'subscription' && left === r.maxSpend && !short
  return { spent, left, resetsIn, short, due }
})
</script>

<template>
  <article class="card allow" :class="{ 'allow--short': view.short }" :style="{ '--accent': row.color }">
    <header class="allow__head">
      <span class="allow__icon">
        <PixelIcon v-if="row.kind === 'agent'" :pattern="GLYPHS.robot" :px="4" :gap="1" motion="scan" :color="row.color" />
        <PixelIcon v-else :seed="row.payee" :size="5" :px="4" :gap="1" motion="shimmer" :color="row.color" />
      </span>
      <div class="allow__who">
        <span class="allow__payee">{{ row.kind === 'agent' ? 'AI agent · pays ' + row.payee : row.payee }}</span>
        <h3 class="h-md">{{ row.title }}</h3>
      </div>
      <slot name="menu" />
    </header>

    <p class="allow__price"><span class="amt">{{ formatUnits(row.maxSpend) }} {{ symbol }}</span> <small>/ {{ formatInterval(row.interval) }}</small></p>

    <div class="allow__meter">
      <PeriodMeter :spent="view.spent" :limit="row.maxSpend" :cells="28" :color="row.color" />
      <div class="allow__line">
        <span>{{ formatUnits(view.spent) }} <span class="c-dim">of {{ formatUnits(row.maxSpend) }} used</span></span>
        <span v-if="view.short" class="warn">Balance too low for the next charge</span>
        <span v-else-if="view.due" class="due"><i class="sq pulse" style="background: var(--c-queue)" /> Due now</span>
        <span v-else class="c-dim">{{ row.kind === 'agent' ? 'Resets' : view.left === 0n ? 'Next charge' : 'New period' }} in {{ formatCountdown(view.resetsIn) }}</span>
      </div>
    </div>

    <footer v-if="$slots.default" class="allow__foot"><slot /></footer>
  </article>
</template>

<style scoped>
.allow { display: grid; gap: 16px; padding: 18px; align-content: start; transition: border-color 200ms; }
.allow:hover { border-color: var(--line2); }
.allow--short { border-color: rgba(239, 68, 68, .35); }
.allow__head { display: grid; grid-template-columns: auto 1fr auto; gap: 12px; align-items: center; }
.allow__icon { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 8px; background: color-mix(in srgb, var(--accent) 9%, transparent); border: 1px solid color-mix(in srgb, var(--accent) 22%, transparent); }
.allow__who { min-width: 0; }
.allow__payee { display: block; font-size: 12px; color: var(--g2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.allow__who h3 { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.allow__price { font-size: 24px; letter-spacing: -0.03em; line-height: 1; }
.allow__price small { font-size: 12px; color: var(--g2); letter-spacing: 0; }
.allow__meter { display: grid; gap: 8px; }
.allow__line { display: flex; justify-content: space-between; gap: 12px; font-size: 12px; }
.due { display: inline-flex; align-items: center; gap: 6px; color: var(--c-queue); }
.warn { color: var(--c-warn); }
.allow__foot { display: flex; align-items: center; gap: 6px; padding-top: 12px; border-top: 1px solid var(--line); }
</style>
