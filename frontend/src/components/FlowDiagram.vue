<script setup lang="ts">
/**
 * Subscribers' wallets → the rules → merchants. Dotted curves with small
 * payments travelling along them. Left: who deposits; right: who may charge,
 * each with its allowance. Pure SVG (SMIL motion), static with reduced motion.
 */
const W = 1000
const H = 380
const HUB = { x: 500, y: 190, size: 132 }

const left = [
  { label: 'Ana', tag: 'Deposit', color: '#a855f7' },
  { label: 'Ben', tag: 'Deposit', color: '#a855f7' },
  { label: 'Chen', tag: 'Deposit', color: '#a855f7' },
  { label: 'AI', tag: 'Budget', color: '#2dd4bf' },
].map((n, i) => ({ ...n, x: 70, y: 55 + i * 90 }))

const right = [
  { label: 'Northwind', tag: '≤ 10 tUSD / 30 d', color: '#3b82f6' },
  { label: 'Atlas API', tag: '≤ 25 tUSD / 7 d', color: '#f59e0b' },
  { label: 'Research', tag: '≤ 50 tUSD / 7 d', color: '#a855f7' },
  { label: 'Blocked', tag: 'not on allow list', color: '#ef4444', denied: true },
].map((n, i) => ({ ...n, x: W - 120, y: 55 + i * 90 }))

const curve = (x1: number, y1: number, x2: number, y2: number) => {
  const mx = (x1 + x2) / 2
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`
}

const inPaths = left.map((n, i) => curve(n.x + 24, n.y, HUB.x - HUB.size / 2, HUB.y - 36 + i * 24))
const outPaths = right.map((n, i) => curve(HUB.x + HUB.size / 2, HUB.y - 36 + i * 24, n.x - 24, n.y))

// Hub mark: the brand coin-with-bar, drawn big.
const MARK = [
  [0, 0, 1, 1, 1, 0, 0],
  [0, 1, 0, 0, 0, 1, 0],
  [1, 0, 0, 0, 0, 0, 1],
  [2, 2, 2, 2, 2, 2, 2],
  [1, 0, 0, 0, 0, 0, 1],
  [0, 1, 0, 0, 0, 1, 0],
  [0, 0, 1, 1, 1, 0, 0],
]
const PX = 8
const markCells = MARK.flatMap((row, y) => row.map((v, x) => ({ x, y, v })).filter((c) => c.v))
const markOrigin = { x: HUB.x - (7 * PX + 6 * 3) / 2, y: HUB.y - (7 * PX + 6 * 3) / 2 }
</script>

<template>
  <svg class="flow" :viewBox="`0 0 ${W} ${H}`" role="img" aria-label="Subscribers deposit into their own wallets; the rules let each merchant charge only its allowance; anyone else is blocked.">
    <!-- connectors -->
    <g fill="none" stroke-linecap="round">
      <path v-for="(d, i) in inPaths" :key="'i' + i" :d="d" class="dash" />
      <path v-for="(d, i) in outPaths" :key="'o' + i" :d="d" class="dash" :class="{ denied: right[i]!.denied }" />
    </g>

    <!-- payments travelling: deposits flow in, allowed charges flow out -->
    <g class="moving">
      <circle v-for="(d, i) in inPaths" :key="'mi' + i" r="2.6" fill="#22c55e">
        <animateMotion :dur="`${3.2 + i * 0.45}s`" :begin="`${i * 0.7}s`" repeatCount="indefinite" :path="d" />
      </circle>
      <template v-for="(d, i) in outPaths" :key="'mo' + i">
        <circle v-if="!right[i]!.denied" r="2.6" :fill="right[i]!.color">
          <animateMotion :dur="`${2.8 + i * 0.5}s`" :begin="`${1 + i * 0.6}s`" repeatCount="indefinite" :path="d" />
        </circle>
        <!-- the blocked one: a dot leaves the hub and dies half way -->
        <circle v-else r="2.6" fill="#ef4444">
          <animateMotion dur="3s" begin="0.5s" repeatCount="indefinite" :path="d" keyPoints="0;0.42;0.42" keyTimes="0;0.6;1" calcMode="linear" />
          <animate attributeName="opacity" dur="3s" begin="0.5s" repeatCount="indefinite" values="1;1;0;0" keyTimes="0;0.6;0.7;1" />
        </circle>
      </template>
    </g>

    <!-- hub -->
    <rect :x="HUB.x - HUB.size / 2" :y="HUB.y - HUB.size / 2" :width="HUB.size" :height="HUB.size" rx="14" class="hub" />
    <rect :x="HUB.x - HUB.size / 2 + 14" :y="HUB.y - HUB.size / 2 + 14" :width="HUB.size - 28" :height="HUB.size - 28" rx="8" class="hub__in" />
    <g shape-rendering="crispEdges">
      <rect
        v-for="(c, i) in markCells"
        :key="i"
        :x="markOrigin.x + c.x * (PX + 3)"
        :y="markOrigin.y + c.y * (PX + 3)"
        :width="PX"
        :height="PX"
        :class="c.v === 2 ? 'mark-bar' : 'mark-coin'"
        :style="{ animationDelay: `${c.x * 90}ms` }"
      />
    </g>
    <text :x="HUB.x" :y="HUB.y + HUB.size / 2 + 22" class="cap" text-anchor="middle">token_period_limit · allow list</text>

    <!-- left nodes -->
    <g v-for="n in left" :key="n.label">
      <circle :cx="n.x" :cy="n.y" r="20" class="node" />
      <text :x="n.x" :y="n.y + 4" text-anchor="middle" class="node__t" :fill="n.color">{{ n.label.length <= 2 ? n.label : n.label.slice(0, 1) }}</text>
      <g :transform="`translate(${n.x + 64}, ${n.y})`">
        <rect x="-32" y="-11" width="64" height="22" rx="4" class="tagbox" />
        <text y="4" text-anchor="middle" class="tag">{{ n.tag }}</text>
      </g>
    </g>

    <!-- right nodes -->
    <g v-for="n in right" :key="n.label" :class="{ denied: n.denied }">
      <g :transform="`translate(${n.x - 104}, ${n.y})`">
        <rect x="-58" y="-11" width="116" height="22" rx="4" class="tagbox" />
        <text y="4" text-anchor="middle" class="tag" :class="{ 'tag--deny': n.denied }">{{ n.tag }}</text>
      </g>
      <circle :cx="n.x" :cy="n.y" r="20" class="node" />
      <rect :x="n.x - 5" :y="n.y - 5" width="10" height="10" rx="2" :fill="n.color" />
      <text :x="n.x + 30" :y="n.y + 4" class="node__label">{{ n.label }}</text>
    </g>
  </svg>
</template>

<style scoped>
.flow { width: 100%; height: auto; overflow: visible; font-family: var(--font); }
.dash { stroke: rgba(255, 255, 255, 0.22); stroke-width: 1.2; stroke-dasharray: 1 5; }
.dash.denied { stroke: rgba(239, 68, 68, 0.35); }
.hub { fill: #0b120d; stroke: rgba(34, 197, 94, 0.25); }
.hub__in { fill: #0f1f14; }
.mark-coin { fill: #fafafa; }
.mark-bar { fill: #22c55e; animation: pulse 2.4s ease-in-out infinite; }
@keyframes pulse { 50% { fill: #86efac; } }
.cap { fill: var(--g2); font-family: var(--mono); font-size: 11px; }
.node { fill: #0c0c0c; stroke: rgba(255, 255, 255, 0.14); }
.node__t { font-size: 13px; font-weight: 500; }
.node__label { fill: var(--g1); font-size: 12px; }
.tagbox { fill: #0c0c0c; stroke: rgba(255, 255, 255, 0.1); }
.tag { fill: var(--g1); font-size: 11px; }
.tag--deny { fill: #ef4444; }
.denied .node { stroke: rgba(239, 68, 68, 0.35); }
@media (prefers-reduced-motion: reduce) {
  .moving { display: none; }
  .mark-bar { animation: none; }
}
</style>
