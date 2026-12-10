<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'
import { ArrowUpRight, Menu, X } from 'lucide-vue-next'
import BrandMark from '@/components/BrandMark.vue'
import WalletButton from '@/components/WalletButton.vue'
import Toaster from '@/components/Toaster.vue'
import { allowance, hasLive, mode, requests, resetSandbox, setMode } from '@/services'
import { health } from '@/chain/provider'
import { explorerAddress, network, repo, repoFile } from '@/config'
import { deployment } from '@/chain/deployment'
import { formatAgo } from '@/lib/format'
import { useNow } from '@/lib/useNow'

const route = useRoute()
const nav = [
  { to: '/plans', label: 'Plans', color: 'var(--c-sub)', also: ['/subscribe'] },
  { to: '/wallet', label: 'My wallet', color: 'var(--c-sub)', also: [] },
  { to: '/merchant', label: 'Merchants', color: 'var(--c-merchant)', also: [] },
  { to: '/agent', label: 'AI agents', color: 'var(--c-queue)', also: [] },
  { to: '/security', label: 'Security', color: 'var(--c-rule)', also: [] },
]
const isOn = (n: { to: string; also: string[] }) => [n.to, ...n.also].some((p) => route.path.startsWith(p))
const home = computed(() => route.name === 'home')

const menu = ref(false)
watch(
  () => route.fullPath,
  () => (menu.value = false),
)

// How fresh what is on screen is: live, a kept copy, or the last thing read before the indexer failed.
const now = useNow(10_000)
const feed = computed(() => {
  if (mode.value === 'sandbox') return { color: 'var(--c-queue)', text: 'Sandbox', title: 'Simulated data in your browser. Nothing touches a chain.' }
  const at = allowance.sync.updatedAt
  if (allowance.sync.error || !health.ok)
    return { color: 'var(--c-warn)', text: `${network.label} · offline`, title: `The chain index cannot be reached. Showing what was read ${at ? formatAgo(at, now.value) : 'earlier'}. Funds are not affected.` }
  if (health.stale) return { color: 'var(--c-queue)', text: `${network.label} · cached`, title: 'The chain index is slow: showing a copy kept a moment ago.' }
  return { color: 'var(--c-token)', text: network.label, title: `Live from the chain via ${health.source}${at ? ` · read ${formatAgo(at, now.value)}` : ''}` }
})
</script>

<template>
  <header class="nav" :class="{ 'nav--home': home }">
    <div class="wrap nav__in">
      <RouterLink to="/" aria-label="Allowance, home"><BrandMark :px="5" /></RouterLink>
      <nav class="nav__links" aria-label="Main">
        <RouterLink v-for="n in nav" :key="n.to" :to="n.to" class="nav__link" :class="{ on: isOn(n) }" :style="{ '--accent': n.color }">
          {{ n.label }}
          <i v-if="n.to === '/wallet' && requests.length" class="dot" :title="`${requests.length} request waiting`" />
        </RouterLink>
      </nav>
      <div class="nav__right">
        <span class="net" :title="feed.title"><i class="sq" :class="{ pulse: mode === 'live' && allowance.sync.loading }" :style="{ background: feed.color }" /> {{ feed.text }}</span>
        <div v-if="hasLive" class="seg" role="group" aria-label="Data">
          <button :class="{ on: mode === 'live' }" title="Real data and real transactions on the chain" @click="setMode('live')">Live</button>
          <button :class="{ on: mode === 'sandbox' }" title="Try every action without a wallet, on simulated data" @click="setMode('sandbox')">Sandbox</button>
        </div>
        <WalletButton />
        <button class="burger" :aria-expanded="menu" aria-label="Menu" @click="menu = !menu"><component :is="menu ? X : Menu" :size="18" :stroke-width="1.5" /></button>
      </div>
    </div>
    <nav v-if="menu" class="sheet" aria-label="Main, mobile">
      <RouterLink v-for="n in nav" :key="n.to" :to="n.to" class="sheet__link" :class="{ on: isOn(n) }">
        <i class="sq" :style="{ background: n.color }" />{{ n.label }}
      </RouterLink>
      <div v-if="hasLive" class="sheet__mode">
        <span class="c-dim">Data</span>
        <div class="seg" role="group" aria-label="Data">
          <button :class="{ on: mode === 'live' }" @click="setMode('live')">Live</button>
          <button :class="{ on: mode === 'sandbox' }" @click="setMode('sandbox')">Sandbox</button>
        </div>
      </div>
    </nav>
  </header>

  <div v-if="mode === 'sandbox' && !home" class="demo">
    <div class="wrap demo__in">
      <i class="sq" style="background: var(--c-queue)" />
      <span><b>Sandbox.</b> Every button works without a wallet. Transactions are simulated in your browser with the same limits the chain enforces.</span>
      <button class="link" @click="resetSandbox()">Reset</button>
      <button v-if="hasLive" class="link" @click="setMode('live')">Back to live data</button>
    </div>
  </div>

  <main>
    <RouterView />
  </main>

  <footer class="foot">
    <div class="wrap foot__in">
      <BrandMark :px="3" />
      <span class="c-dim">Recurring payments on Cardano. The money stays in a wallet you own.</span>
      <nav class="foot__links" aria-label="Project">
        <a :href="repo" target="_blank" rel="noopener" class="link">GitHub <ArrowUpRight :size="12" :stroke-width="1.5" /></a>
        <a :href="repoFile('spec/allowance.md')" target="_blank" rel="noopener" class="link">Spec <ArrowUpRight :size="12" :stroke-width="1.5" /></a>
        <a v-if="deployment?.scripts?.accountAddress" :href="explorerAddress(deployment.scripts.accountAddress)" target="_blank" rel="noopener" class="link">
          Contract on {{ network.label }} <ArrowUpRight :size="12" :stroke-width="1.5" />
        </a>
        <RouterLink to="/security" class="link">Security</RouterLink>
      </nav>
    </div>
  </footer>

  <Toaster />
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
.nav__link { position: relative; height: 30px; display: inline-flex; align-items: center; gap: 6px; padding: 0 10px; border-radius: 4px; color: var(--g1); white-space: nowrap; transition: color 120ms, background-color 120ms; }
.nav__link:hover { color: var(--fg); background: var(--active); }
.nav__link.on { color: var(--fg); }
.nav__link.on::after { content: ''; position: absolute; left: 10px; right: 10px; bottom: -13px; height: 2px; background: var(--accent); }
.dot { width: 6px; height: 6px; border-radius: 50%; background: var(--c-queue); animation: pulse 1.6s ease-in-out infinite; }
.nav__right { margin-left: auto; display: flex; align-items: center; gap: 12px; }
.net { display: inline-flex; align-items: center; gap: 8px; color: var(--g2); font-size: 12px; white-space: nowrap; cursor: help; }
.seg { display: inline-flex; padding: 2px; border-radius: 6px; background: var(--active); }
.seg button { height: 24px; padding: 0 10px; border-radius: 4px; font-size: 12px; color: var(--g2); transition: color 120ms, background-color 120ms; }
.seg button:hover { color: var(--fg); }
.seg button.on { color: var(--fg); background: rgba(255, 255, 255, .1); }
.burger { display: none; width: 32px; height: 32px; place-items: center; border-radius: 4px; color: var(--g1); }
.burger:hover { background: var(--active); color: var(--fg); }
.sheet { display: none; }

.demo { border-bottom: 1px solid var(--line); color: var(--g1); font-size: 12px; }
.demo__in { display: flex; align-items: center; gap: 12px; padding-top: 9px; padding-bottom: 9px; flex-wrap: wrap; }
.demo b { color: var(--c-queue); font-weight: 500; }
.demo .link { font-size: 12px; text-decoration: underline; text-underline-offset: 3px; }
main { min-height: calc(100vh - var(--nav-h) - 80px); }
.foot { border-top: 1px solid var(--line); }
.foot__in { display: flex; align-items: center; gap: 20px; min-height: 80px; font-size: 12px; }
.foot__links { margin-left: auto; display: flex; gap: 18px; flex-wrap: wrap; }

@media (max-width: 1080px) {
  .nav__in { gap: 14px; }
  .nav__link { padding: 0 7px; }
  .net { display: none; }
}
@media (max-width: 860px) {
  .nav__links, .nav__right .seg { display: none; }
  .burger { display: grid; }
  .sheet { display: grid; position: absolute; left: 0; right: 0; top: var(--nav-h); padding: 8px var(--gutter) 16px; background: rgba(5, 5, 5, .97); border-bottom: 1px solid var(--line2); }
  .sheet__link { display: flex; align-items: center; gap: 12px; height: 46px; font-size: 15px; color: var(--g1); border-bottom: 1px solid var(--line); }
  .sheet__link.on { color: var(--fg); }
  .sheet__mode { display: flex; align-items: center; justify-content: space-between; padding-top: 14px; }
  .foot__in { flex-direction: column; align-items: flex-start; gap: 12px; padding-top: 20px; padding-bottom: 20px; }
  .foot__links { margin-left: 0; }
}
</style>
