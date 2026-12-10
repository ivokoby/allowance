<script setup lang="ts">
import { RouterLink, RouterView, useRoute } from 'vue-router'
import { computed } from 'vue'
import BrandMark from '@/components/BrandMark.vue'
import WalletButton from '@/components/WalletButton.vue'
import { allowance } from '@/services'
import { network } from '@/config'

const route = useRoute()
const nav = [
  { to: '/plans', label: 'Plans', color: 'var(--c-sub)', also: ['/subscribe'] },
  { to: '/subscriptions', label: 'My subscriptions', color: 'var(--c-sub)', also: [] },
  { to: '/merchant', label: 'For merchants', color: 'var(--c-merchant)', also: [] },
  { to: '/agent', label: 'AI agents', color: 'var(--c-queue)', also: [] },
  { to: '/security', label: 'How it’s secured', color: 'var(--c-rule)', also: [] },
]
const isOn = (n: { to: string; also: string[] }) => [n.to, ...n.also].some((p) => route.path.startsWith(p))
const home = computed(() => route.name === 'home')
</script>

<template>
  <header class="nav" :class="{ 'nav--home': home }">
    <div class="wrap nav__in">
      <RouterLink to="/" aria-label="Allowance, home"><BrandMark :px="5" /></RouterLink>
      <nav class="nav__links" aria-label="Main">
        <RouterLink v-for="n in nav" :key="n.to" :to="n.to" class="nav__link" :class="{ on: isOn(n) }" :style="{ '--accent': n.color }">
          {{ n.label }}
        </RouterLink>
      </nav>
      <div class="nav__right">
        <span class="net"><i class="sq" style="background: var(--c-token)" /> {{ network.label }}</span>
        <WalletButton />
      </div>
    </div>
  </header>

  <div v-if="allowance.mode === 'demo' && !home" class="demo">
    <div class="wrap demo__in">
      <i class="sq" style="background: var(--c-queue)" />
      <span><b>Demo data.</b> Transactions are simulated in your browser with the same limits the on-chain rules enforce. Wallet connection is real.</span>
    </div>
  </div>

  <main>
    <RouterView />
  </main>

  <footer class="foot">
    <div class="wrap foot__in">
      <BrandMark :px="3" />
      <span class="c-dim">Non-custodial recurring payments on Cardano · built on contracts-library</span>
      <RouterLink to="/security" class="c-dim">How it’s secured</RouterLink>
    </div>
  </footer>
</template>

<style scoped>
.nav { position: sticky; top: 0; z-index: 30; height: var(--nav-h); }
/* Blurred backdrop that fades out below the bar instead of ending in a hard line */
.nav::before {
  content: ''; position: absolute; inset: 0 0 -28px 0; z-index: -1; pointer-events: none;
  background: linear-gradient(to bottom, rgba(5, 5, 5, .82) 0%, rgba(5, 5, 5, .55) 60%, rgba(5, 5, 5, 0) 100%);
  backdrop-filter: blur(14px) saturate(1.2); -webkit-backdrop-filter: blur(14px) saturate(1.2);
  mask-image: linear-gradient(to bottom, #000 0%, #000 55%, transparent 100%);
  -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 55%, transparent 100%);
}
.nav__in { height: 100%; display: flex; align-items: center; gap: 28px; }
.nav__links { display: flex; gap: 4px; }
.nav__link { position: relative; height: 30px; display: inline-flex; align-items: center; padding: 0 10px; border-radius: 4px; color: var(--g1); transition: color 120ms, background-color 120ms; }
.nav__link:hover { color: var(--fg); background: var(--active); }
.nav__link.on { color: var(--fg); }
.nav__link.on::after { content: ''; position: absolute; left: 10px; right: 10px; bottom: -13px; height: 2px; background: var(--accent); }
.nav__right { margin-left: auto; display: flex; align-items: center; gap: 14px; }
.net { display: inline-flex; align-items: center; gap: 8px; color: var(--g2); font-size: 12px; }
.demo { border-bottom: 1px solid var(--line); color: var(--g1); font-size: 12px; }
.demo__in { display: flex; align-items: center; gap: 10px; padding-top: 9px; padding-bottom: 9px; }
.demo b { color: var(--fg); font-weight: 500; }
main { min-height: calc(100vh - var(--nav-h) - 80px); }
.foot { border-top: 1px solid var(--line); }
.foot__in { display: flex; align-items: center; gap: 20px; height: 80px; font-size: 12px; }
.foot__in a:last-child { margin-left: auto; }
.foot__in a:last-child:hover { color: var(--fg); }
@media (max-width: 860px) {
  .nav__in { gap: 10px; }
  .nav__in > a :deep(.brand__name) { display: none; }
  .nav__links { overflow-x: auto; scrollbar-width: none; }
  .nav__link { padding: 0 6px; font-size: 12px; white-space: nowrap; }
  .nav__link.on::after { left: 6px; right: 6px; }
  .net { display: none; }
  .foot__in { flex-wrap: wrap; height: auto; padding-top: 20px; padding-bottom: 20px; }
}
</style>
