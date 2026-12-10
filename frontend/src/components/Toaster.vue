<script setup lang="ts">
/**
 * Notifications, bottom right: a transaction's progress, a charge that landed,
 * a rule that refused, a request that waits for a decision. See lib/notify.ts.
 */
import { useRouter } from 'vue-router'
import { ArrowUpRight, X } from 'lucide-vue-next'
import PixelIcon from './PixelIcon.vue'
import { GLYPHS, type PixelMotion } from '@/lib/pixel'
import { dismiss, notices, type Notice, type NoticeKind } from '@/lib/notify'
import { explorerTx } from '@/config'
import { mode } from '@/services'

const router = useRouter()

const LOOK: Record<NoticeKind, { glyph: readonly string[]; motion: PixelMotion; color: string }> = {
  progress: { glyph: GLYPHS.mark, motion: 'orbit', color: '#a3a3a3' },
  success: { glyph: GLYPHS.check, motion: 'shimmer', color: '#22c55e' },
  info: { glyph: GLYPHS.mark, motion: 'shimmer', color: '#a3a3a3' },
  charge: { glyph: GLYPHS.coin, motion: 'ripple', color: '#86efac' },
  error: { glyph: GLYPHS.blocked, motion: 'blink', color: '#ef4444' },
  refused: { glyph: GLYPHS.shield, motion: 'blink', color: '#ef4444' },
  ask: { glyph: GLYPHS.bell, motion: 'beat', color: '#eab308' },
}

function act(n: Notice) {
  if (n.action?.run) n.action.run()
  if (n.action?.to) void router.push(n.action.to)
  dismiss(n.id)
}
</script>

<template>
  <TransitionGroup tag="ol" name="toast" class="toaster" aria-live="polite" aria-label="Notifications">
    <li v-for="n in notices" :key="n.id" class="toast" :class="`toast--${n.kind}`" :role="n.kind === 'error' ? 'alert' : 'status'">
      <span class="toast__icon">
        <PixelIcon :pattern="LOOK[n.kind].glyph" :px="4" :gap="1" :motion="LOOK[n.kind].motion" :color="n.color ?? LOOK[n.kind].color" />
      </span>
      <div class="toast__text">
        <p class="toast__title">{{ n.title }}</p>
        <p v-if="n.body" class="toast__body">{{ n.body }}</p>
        <div v-if="n.action || (n.txHash && mode === 'live')" class="toast__row">
          <button v-if="n.action" class="btn btn--solid btn--sm" @click="act(n)">{{ n.action.label }}</button>
          <a v-if="n.txHash && mode === 'live'" :href="explorerTx(n.txHash)" target="_blank" rel="noopener" class="link">Transaction <ArrowUpRight :size="12" :stroke-width="1.5" /></a>
        </div>
      </div>
      <button class="toast__x" aria-label="Dismiss" @click="dismiss(n.id)"><X :size="14" :stroke-width="1.5" /></button>
      <i v-if="n.kind === 'progress'" class="toast__bar" />
    </li>
  </TransitionGroup>
</template>

<style scoped>
.toaster { position: fixed; right: 20px; bottom: 20px; z-index: 200; display: flex; flex-direction: column; gap: 8px; width: min(360px, calc(100vw - 24px)); pointer-events: none; }
.toast { position: relative; overflow: hidden; pointer-events: auto; display: grid; grid-template-columns: 28px 1fr 20px; gap: 12px; align-items: start; padding: 14px; border-radius: 10px; background: #0c0c0c; border: 1px solid var(--line2); box-shadow: 0 16px 40px rgba(0, 0, 0, .6); }
.toast--error, .toast--refused { border-color: rgba(239, 68, 68, .4); }
.toast--ask { border-color: rgba(234, 179, 8, .4); }
.toast--charge { border-color: rgba(134, 239, 172, .28); }
.toast__icon { display: grid; place-items: center; width: 28px; height: 28px; }
.toast__title { font-size: 13px; font-weight: 500; line-height: 1.35; }
.toast__body { margin-top: 2px; font-size: 12px; color: var(--g1); line-height: 1.45; overflow-wrap: anywhere; }
.toast__row { display: flex; align-items: center; gap: 12px; margin-top: 10px; font-size: 12px; }
.toast__x { color: var(--g2); display: grid; place-items: center; width: 20px; height: 20px; border-radius: 4px; }
.toast__x:hover { color: var(--fg); background: var(--active); }
.toast__bar { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background-image: repeating-linear-gradient(90deg, var(--g1) 0 2px, transparent 2px 6px); background-size: 12px 2px; animation: march .5s linear infinite; opacity: .7; }
@keyframes march { to { background-position: 12px 0; } }

.toast-enter-active, .toast-leave-active { transition: opacity 220ms var(--ease), transform 220ms var(--ease); }
.toast-enter-from { opacity: 0; transform: translateY(12px); }
.toast-leave-to { opacity: 0; transform: translateX(16px); }
.toast-leave-active { position: absolute; right: 0; left: 0; }
.toast-move { transition: transform 220ms var(--ease); }

@media (max-width: 860px) {
  .toaster { right: 12px; bottom: 12px; }
}
</style>
