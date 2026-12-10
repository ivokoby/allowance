<script setup lang="ts">
/**
 * How a charge moves: from a subscriber's own wallet, through the on-chain
 * rules, to a merchant. Allowed charges reach their merchant; a payment to an
 * address that is not on the allow list stops half way.
 * Pure SVG + SMIL motion; the moving dots hide with reduced motion.
 */
import PixelIcon from './PixelIcon.vue'

const W = 1000
const H = 400
const HUB = { x: 500, y: 215, size: 150 }
const ROWS = [125, 215, 305]
const ICON = 36

const left = [
  { seed: 'ana-wallet', color: '#a855f7', title: 'Ana’s wallet', sub: '40 tUSD inside' },
  { seed: 'ben-wallet', color: '#a855f7', title: 'Ben’s wallet', sub: '75 tUSD inside' },
  { seed: 'agent-budget', color: '#2dd4bf', title: 'AI agent wallet', sub: '100 tUSD weekly budget' },
].map((n, i) => ({ ...n, y: ROWS[i]! }))

const right = [
  { seed: 'northwind', color: '#3b82f6', title: 'Northwind', sub: '≤ 10 tUSD every 30 days', denied: false },
  { seed: 'atlas-api', color: '#f59e0b', title: 'Atlas API', sub: '≤ 25 tUSD every 7 days', denied: false },
  { seed: 'stranger', color: '#ef4444', title: 'Unknown address', sub: 'not allowed — rejected', denied: true },
].map((n, i) => ({ ...n, y: ROWS[i]! }))

const L_END = 250 // where left connectors start
const R_START = 750 // where right connectors end

const curve = (x1: number, y1: number, x2: number, y2: number) => {
  const mx = (x1 + x2) / 2
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`
}
const inPaths = left.map((n, i) => curve(L_END, n.y, HUB.x - HUB.size / 2, HUB.y - 30 + i * 30))
const outPaths = right.map((n, i) => curve(HUB.x + HUB.size / 2, HUB.y - 30 + i * 30, R_START, n.y))

const MARK = ['0023200', '0030300', '0220220', '0300030', '3333333', '2000002', '3100013']
const MARK_PX = 11
const MARK_SIZE = 7 * MARK_PX + 6 * Math.round(MARK_PX / 5)
</script>

<template>
  <svg class="flow" :viewBox="`0 0 ${W} ${H}`" role="img" aria-label="A charge leaves the subscriber's own wallet, passes the on-chain rules, and reaches the merchant only if it is within the allowance; payments to any other address are rejected.">
    <!-- column headers -->
    <text x="0" y="28" class="head">Subscriber wallets</text>
    <text :x="HUB.x" y="28" class="head" text-anchor="middle">On-chain rules</text>
    <text :x="W" y="28" class="head" text-anchor="end">Merchants</text>
    <line x1="0" y1="46" :x2="W" y2="46" class="rule" />

    <!-- connectors -->
    <g fill="none" stroke-linecap="round">
      <path v-for="(d, i) in inPaths" :key="'i' + i" :d="d" class="dash" />
      <path v-for="(d, i) in outPaths" :key="'o' + i" :d="d" class="dash" :class="{ denied: right[i]!.denied }" />
    </g>

    <!-- charges travelling -->
    <g class="moving">
      <circle v-for="(d, i) in inPaths" :key="'mi' + i" r="3" fill="#22c55e">
        <animateMotion :dur="`${2.6 + i * 0.4}s`" :begin="`${i * 0.8}s`" repeatCount="indefinite" :path="d" />
      </circle>
      <template v-for="(d, i) in outPaths" :key="'mo' + i">
        <circle v-if="!right[i]!.denied" r="3" fill="#22c55e">
          <animateMotion :dur="`${2.6 + i * 0.4}s`" :begin="`${1.3 + i * 0.8}s`" repeatCount="indefinite" :path="d" />
        </circle>
        <g v-else>
          <circle r="3" fill="#ef4444">
            <animateMotion dur="3s" begin="0.4s" repeatCount="indefinite" :path="d" keyPoints="0;0.45;0.45" keyTimes="0;0.55;1" calcMode="linear" />
            <animate attributeName="opacity" dur="3s" begin="0.4s" repeatCount="indefinite" values="1;1;0;0" keyTimes="0;0.55;0.68;1" />
          </circle>
        </g>
      </template>
    </g>

    <!-- hub -->
    <rect :x="HUB.x - HUB.size / 2" :y="HUB.y - HUB.size / 2" :width="HUB.size" :height="HUB.size" rx="16" class="hub" />
    <foreignObject :x="HUB.x - MARK_SIZE / 2" :y="HUB.y - MARK_SIZE / 2" :width="MARK_SIZE" :height="MARK_SIZE">
      <PixelIcon :pattern="MARK" :px="MARK_PX" motion="sweep" />
    </foreignObject>
    <text :x="HUB.x" :y="HUB.y + HUB.size / 2 + 26" class="cap" text-anchor="middle">price per period · only to the merchant</text>

    <!-- left: whose money -->
    <g v-for="n in left" :key="n.seed">
      <foreignObject x="0" :y="n.y - ICON / 2" :width="ICON" :height="ICON">
        <PixelIcon :seed="n.seed" :color="n.color" :size="6" :px="5" motion="shimmer" />
      </foreignObject>
      <text :x="ICON + 14" :y="n.y - 3" class="t">{{ n.title }}</text>
      <text :x="ICON + 14" :y="n.y + 14" class="s">{{ n.sub }}</text>
    </g>

    <!-- right: who may charge -->
    <g v-for="n in right" :key="n.seed">
      <foreignObject :x="W - ICON" :y="n.y - ICON / 2" :width="ICON" :height="ICON">
        <PixelIcon :seed="n.seed" :color="n.color" :size="6" :px="5" :motion="n.denied ? 'still' : 'shimmer'" />
      </foreignObject>
      <text :x="W - ICON - 14" :y="n.y - 3" class="t" text-anchor="end" :class="{ 'is-denied': n.denied }">{{ n.title }}</text>
      <text :x="W - ICON - 14" :y="n.y + 14" class="s" text-anchor="end" :class="{ 'is-denied': n.denied }">{{ n.sub }}</text>
    </g>
  </svg>
</template>

<style scoped>
.flow { width: 100%; height: auto; overflow: visible; font-family: var(--font); }
.head { fill: var(--g2); font-family: var(--mono); font-size: 11px; text-transform: uppercase; letter-spacing: .06em; }
.rule { stroke: var(--line); }
.dash { stroke: rgba(255, 255, 255, 0.22); stroke-width: 1.2; stroke-dasharray: 1 5; }
.dash.denied { stroke: rgba(239, 68, 68, 0.38); }
.hub { fill: #0a110c; stroke: rgba(34, 197, 94, 0.22); }
.cap { fill: var(--g2); font-size: 12px; }
.t { fill: var(--fg); font-size: 14px; font-weight: 500; }
.s { fill: var(--g2); font-size: 12px; }
.t.is-denied { fill: #ef4444; }
@media (prefers-reduced-motion: reduce) {
  .moving { display: none; }
}
</style>
