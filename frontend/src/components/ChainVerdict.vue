<script setup lang="ts">
/**
 * What the on-chain rule answered to a transaction that should not pass: the
 * transaction is built for real from the chain's current state and the
 * contract's own code is run on it, the way every node runs it before
 * accepting a transaction. Nothing is signed. The refusal is the product's
 * proof, so it gets a panel of its own.
 */
import { computed } from 'vue'
import PixelIcon from './PixelIcon.vue'
import { GLYPHS } from '@/lib/pixel'
import { formatUnits } from '@/lib/format'
import type { AttackKind, Verdict } from '@/services'

const props = defineProps<{ verdict: Verdict | null; busy?: boolean; symbol?: string; error?: string }>()

const WHY: Record<AttackKind, string> = {
  over: 'It asked for more than this allowance has left in the period.',
  twice: 'It asked for the price again in a period that is already charged.',
  elsewhere: 'It paid an address that is not the one this allowance names.',
  stranger: 'It was signed by a key that is not allowed to charge this allowance.',
  ada: 'It tried to take ADA out of the wallet along with the payment.',
  valid: 'This period is already charged in full, so even the right key gets nothing more.',
}

const sym = computed(() => props.symbol ?? 'tUSD')
const amounts = computed(() => props.verdict && (props.verdict.attack === 'over' || props.verdict.attack === 'twice'))
const width = (part: bigint, whole: bigint) => (whole > 0n ? `${Math.max(2, Math.min(100, Number((part * 100n) / whole)))}%` : '2%')
</script>

<template>
  <div v-if="busy" class="verdict verdict--busy" role="status">
    <PixelIcon :pattern="GLYPHS.shield" :px="6" :gap="1" motion="scan" color="#a3a3a3" />
    <div>
      <p class="verdict__title">Running the on-chain rule…</p>
      <p class="verdict__why">Building the real transaction and running the contract on it. Nothing is signed.</p>
    </div>
  </div>

  <div v-else-if="verdict" class="verdict" :class="verdict.refused ? 'verdict--no' : 'verdict--yes'" role="status">
    <div class="verdict__head">
      <PixelIcon :pattern="verdict.refused ? GLYPHS.shield : GLYPHS.check" :px="6" :gap="1" :motion="verdict.refused ? 'blink' : 'shimmer'" :color="verdict.refused ? '#ef4444' : '#22c55e'" />
      <div>
        <p class="verdict__title">{{ verdict.refused ? 'Refused by the on-chain rule' : 'Accepted by the on-chain rule' }}</p>
        <p class="verdict__why">{{ verdict.refused ? WHY[verdict.attack] : verdict.message }}</p>
      </div>
      <span class="verdict__stamp" aria-hidden="true">{{ verdict.refused ? 'INVALID' : 'VALID' }}</span>
    </div>

    <dl v-if="amounts && verdict.refused" class="verdict__bars">
      <div>
        <dt>Asked</dt>
        <dd><i class="bar bar--asked" :style="{ width: '100%' }" /><b>{{ formatUnits(verdict.asked) }} {{ sym }}</b></dd>
      </div>
      <div>
        <dt>Allowed</dt>
        <dd><i class="bar bar--allowed" :style="{ width: width(verdict.allowed, verdict.asked) }" /><b>{{ formatUnits(verdict.allowed) }} {{ sym }}</b></dd>
      </div>
    </dl>

    <p class="verdict__foot">
      <span class="mono">rule: allowances</span>
      <span>{{ verdict.simulated ? 'simulated in the sandbox' : `the same script every node runs · ${(verdict.ms / 1000).toFixed(1)} s` }}</span>
      <span>nothing was signed or sent</span>
    </p>
  </div>

  <p v-else-if="error" class="err">{{ error }}</p>
</template>

<style scoped>
.verdict { display: grid; gap: 16px; padding: 18px; border-radius: 10px; border: 1px solid var(--line2); background: var(--surface); }
.verdict--busy { grid-template-columns: auto 1fr; align-items: center; }
.verdict--no { border-color: rgba(239, 68, 68, .5); background: #120707; animation: land 380ms var(--ease); }
.verdict--yes { border-color: rgba(34, 197, 94, .5); background: #07120a; }
@keyframes land { from { transform: scale(1.03); opacity: 0; } to { transform: none; opacity: 1; } }
.verdict__head { display: grid; grid-template-columns: auto 1fr auto; gap: 14px; align-items: center; }
.verdict__title { font-size: 17px; letter-spacing: -0.02em; font-weight: 500; }
.verdict--no .verdict__title { color: #fca5a5; }
.verdict--yes .verdict__title { color: var(--c-mint); }
.verdict__why { margin-top: 2px; color: var(--g1); line-height: 1.5; }
.verdict__stamp { font-family: var(--mono); font-size: 11px; letter-spacing: .14em; padding: 4px 8px; border-radius: 4px; border: 1px solid currentColor; color: #ef4444; transform: rotate(-4deg); animation: stamp 420ms 120ms var(--ease) both; }
.verdict--yes .verdict__stamp { color: var(--c-token); }
@keyframes stamp { from { transform: rotate(-4deg) scale(2); opacity: 0; } to { transform: rotate(-4deg) scale(1); opacity: 1; } }
.verdict__bars { display: grid; gap: 8px; }
.verdict__bars div { display: grid; grid-template-columns: 64px 1fr; align-items: center; gap: 12px; }
.verdict__bars dt { color: var(--g2); font-size: 12px; }
.verdict__bars dd { display: flex; align-items: center; gap: 10px; }
.verdict__bars b { font-weight: 500; white-space: nowrap; }
.bar { display: block; height: 10px; border-radius: 2px; flex: 0 1 auto; max-width: calc(100% - 96px); }
.bar--asked { background: #ef4444; }
.bar--allowed { background: var(--c-mint); }
.verdict__foot { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 11px; color: var(--g2); padding-top: 12px; border-top: 1px solid var(--line); }
@media (max-width: 860px) {
  .verdict__stamp { display: none; }
  .verdict__head { grid-template-columns: auto 1fr; }
}
</style>
