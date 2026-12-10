<script setup lang="ts">
/**
 * What Allowance makes possible. Left: who pays — any wallet owner (a person,
 * a company, a DAO) keeps the money in a wallet they control. Middle: the
 * on-chain rules. Right: everyone who may pull money, and how much per period.
 *
 * The diagram cycles through the use cases: one payment travels from the
 * payer, through the rules, to its recipient, while the hub reads out the
 * rule. A payment to an address that has no allowance is stopped at the hub.
 * Hover (or focus) a use case to play it.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import PixelIcon from './PixelIcon.vue'
import { GLYPHS, type PixelMotion } from '@/lib/pixel'

const W = 1200
const H = 560
const TILE = 44
const MINT = '#86efac'

interface Payer { title: string; sub: string; glyph: readonly string[]; motion: PixelMotion; color: string }
interface UseCase {
  title: string
  who: string
  price?: string
  period?: string
  payer: number
  glyph: readonly string[]
  motion: PixelMotion
  color: string
  denied?: boolean
}

const payers: Payer[] = [
  { title: 'You', sub: 'personal wallet', glyph: GLYPHS.person, motion: 'shimmer', color: '#e5e5e5' },
  { title: 'Your company', sub: 'treasury', glyph: GLYPHS.building, motion: 'scan', color: '#e5e5e5' },
  { title: 'Your DAO', sub: 'community treasury', glyph: GLYPHS.dao, motion: 'ripple', color: '#e5e5e5' },
]

const cases: UseCase[] = [
  { title: 'Streaming', who: 'Northwind TV', price: '10 tUSD', period: '30 days', payer: 0, glyph: GLYPHS.play, motion: 'shimmer', color: '#3b82f6' },
  { title: 'Creator membership', who: 'a podcast you support', price: '5 tUSD', period: '30 days', payer: 0, glyph: GLYPHS.heart, motion: 'beat', color: '#ec4899' },
  { title: 'Pocket money', who: 'your kid’s wallet', price: '20 tUSD', period: '7 days', payer: 0, glyph: GLYPHS.star, motion: 'ripple', color: '#eab308' },
  { title: 'AI agent budget', who: 'your research agent', price: '50 tUSD', period: '7 days', payer: 1, glyph: GLYPHS.robot, motion: 'scan', color: '#a855f7' },
  { title: 'API usage', who: 'Atlas API', price: '25 tUSD', period: '7 days', payer: 1, glyph: GLYPHS.server, motion: 'rain', color: '#f59e0b' },
  { title: 'Contributor payroll', who: 'a core developer', price: '2,000 tUSD', period: '30 days', payer: 2, glyph: GLYPHS.payroll, motion: 'orbit', color: '#2dd4bf' },
  { title: 'Anyone else', who: 'no allowance', payer: 0, glyph: GLYPHS.blocked, motion: 'blink', color: '#ef4444', denied: true },
]

// Geometry
const HUB = { x: 480, y: 280, w: 200, h: 200 }
const L_TILE_X = 150 // left tiles: [150, 194]
const R_TILE_X = 790 // right tiles: [790, 834]
const payerY = (i: number) => HUB.y + (i - 1) * 120
const caseY = (i: number) => 64 + i * ((H - 104) / (cases.length - 1))

function curve(x1: number, y1: number, x2: number, y2: number) {
  const mx = (x1 + x2) / 2
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`
}
// left: payer tile right edge → hub left edge (ports spread over the hub side)
const inPaths = payers.map((_, i) => curve(L_TILE_X + TILE, payerY(i), HUB.x - HUB.w / 2, HUB.y - 50 + i * 50))
// right: hub right edge → use-case tile left edge
const outPaths = cases.map((_, i) =>
  curve(HUB.x + HUB.w / 2, HUB.y - 75 + i * (150 / (cases.length - 1)), R_TILE_X, caseY(i)),
)

// Which use case is playing
const active = ref(0)
const hovering = ref(false)
const current = computed(() => cases[active.value]!)

// The travelling payment, drawn by JS so it can go payer → hub → recipient in one run
const inRefs = ref<SVGPathElement[]>([])
const outRefs = ref<SVGPathElement[]>([])
const dot = ref({ x: -100, y: -100, opacity: 0, red: false })
const stopped = ref(false)

const CYCLE = 2800 // ms per use case
let raf = 0
let start = 0

function frame(now: number) {
  raf = requestAnimationFrame(frame)
  if (!start) start = now
  let e = now - start
  if (e > CYCLE) {
    if (!hovering.value) active.value = (active.value + 1) % cases.length
    start = now
    e = 0
  }
  const c = cases[active.value]!
  const pin = inRefs.value[c.payer]
  const pout = outRefs.value[active.value]
  if (!pin || !pout) return
  const p = e / (CYCLE * 0.82) // 0..1 = full trip, then a short rest
  stopped.value = false
  if (p <= 0.5) {
    const pt = pin.getPointAtLength((p / 0.5) * pin.getTotalLength())
    dot.value = { x: pt.x, y: pt.y, opacity: 1, red: false }
  } else if (c.denied) {
    // reaches the hub, turns red and fades: the rules reject it
    const pt = pout.getPointAtLength(0)
    const fade = Math.max(0, 1 - (p - 0.5) / 0.25)
    stopped.value = p > 0.5
    dot.value = { x: pt.x, y: pt.y, opacity: fade, red: true }
  } else if (p <= 1) {
    const pt = pout.getPointAtLength(((p - 0.5) / 0.5) * pout.getTotalLength())
    dot.value = { x: pt.x, y: pt.y, opacity: 1, red: false }
  } else {
    dot.value = { ...dot.value, opacity: Math.max(0, 1 - (p - 1) / 0.15) }
  }
}

function play(i: number) {
  hovering.value = true
  if (active.value !== i) {
    active.value = i
    start = 0
  }
}
function release() { hovering.value = false }

onMounted(() => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  raf = requestAnimationFrame(frame)
})
onBeforeUnmount(() => cancelAnimationFrame(raf))

const isActivePayer = (i: number) => current.value.payer === i
</script>

<template>
  <svg class="flow" :viewBox="`0 0 ${W} ${H}`" role="img" aria-label="Any wallet owner — a person, a company or a DAO — can give someone an allowance: a fixed amount per period, only to them. Streaming, memberships, pocket money, AI agent budgets, API usage and payroll all work the same way; anyone without an allowance is rejected.">
    <!-- connectors: dim by default, the active route lights up -->
    <g fill="none" stroke-linecap="round">
      <path
        v-for="(d, i) in inPaths"
        :key="'i' + i"
        :ref="(el) => (inRefs[i] = el as SVGPathElement)"
        :d="d"
        class="wire"
        :class="{ on: isActivePayer(i) }"
      />
      <path
        v-for="(d, i) in outPaths"
        :key="'o' + i"
        :ref="(el) => (outRefs[i] = el as SVGPathElement)"
        :d="d"
        class="wire"
        :class="{ on: active === i && !cases[i]!.denied, deny: cases[i]!.denied, 'deny-on': active === i && cases[i]!.denied }"
      />
    </g>

    <!-- the payment -->
    <circle :cx="dot.x" :cy="dot.y" r="4.5" :fill="dot.red ? '#ef4444' : MINT" :opacity="dot.opacity" class="pay" />
    <circle :cx="dot.x" :cy="dot.y" r="10" :fill="dot.red ? '#ef4444' : MINT" :opacity="dot.opacity * 0.18" />

    <!-- hub: the rules -->
    <g>
      <rect :x="HUB.x - HUB.w / 2" :y="HUB.y - HUB.h / 2" :width="HUB.w" :height="HUB.h" rx="20" class="hub" :class="{ 'hub--deny': current.denied && stopped }" />
      <foreignObject :x="HUB.x - 39" :y="HUB.y - 70" width="78" height="78">
        <PixelIcon :pattern="GLYPHS.vault" :px="14" :gap="2" motion="orbit" :speed="0.8" :color="current.denied && stopped ? '#ef4444' : '#22c55e'" />
      </foreignObject>
      <text :x="HUB.x" :y="HUB.y + 36" text-anchor="middle" class="hub__k">{{ current.denied ? 'No allowance' : current.title }}</text>
      <text v-if="!current.denied" :x="HUB.x" :y="HUB.y + 60" text-anchor="middle" class="hub__price">
        <tspan :fill="MINT">{{ current.price }}</tspan><tspan class="hub__per"> / {{ current.period }}</tspan>
      </text>
      <text v-else :x="HUB.x" :y="HUB.y + 60" text-anchor="middle" class="hub__price" fill="#ef4444">Rejected</text>
      <text :x="HUB.x" :y="HUB.y + 80" text-anchor="middle" class="hub__who">{{ current.denied ? 'the transaction is invalid' : 'only to ' + current.who }}</text>
    </g>
    <text :x="HUB.x" :y="HUB.y + HUB.h / 2 + 28" text-anchor="middle" class="caption">On-chain rules · checked on every payment</text>

    <!-- left: who pays -->
    <text x="0" :y="payerY(0) - 70" class="head">Who pays</text>
    <g v-for="(p, i) in payers" :key="p.title" :class="['node', { dim: !isActivePayer(i) }]">
      <rect :x="L_TILE_X" :y="payerY(i) - TILE / 2" :width="TILE" :height="TILE" rx="10" class="tile" />
      <foreignObject :x="L_TILE_X + 7" :y="payerY(i) - 15" width="30" height="30">
        <PixelIcon :pattern="p.glyph" :px="5" :gap="1" :motion="p.motion" :color="p.color" />
      </foreignObject>
      <text :x="L_TILE_X - 16" :y="payerY(i) - 3" text-anchor="end" class="t">{{ p.title }}</text>
      <text :x="L_TILE_X - 16" :y="payerY(i) + 15" text-anchor="end" class="s">{{ p.sub }}</text>
    </g>

    <!-- right: who may charge, and how much -->
    <text :x="R_TILE_X" y="22" class="head">Who can charge · how much</text>
    <g
      v-for="(c, i) in cases"
      :key="c.title"
      :class="['node', 'case', { dim: active !== i }]"
      tabindex="0"
      @mouseenter="play(i)"
      @mouseleave="release"
      @focus="play(i)"
      @blur="release"
    >
      <rect :x="R_TILE_X - 6" :y="caseY(i) - TILE / 2 - 6" :width="W - R_TILE_X + 6" :height="TILE + 12" rx="10" class="hit" />
      <rect :x="R_TILE_X" :y="caseY(i) - TILE / 2" :width="TILE" :height="TILE" rx="10" class="tile" :style="active === i ? { stroke: c.color } : undefined" />
      <foreignObject :x="R_TILE_X + 7" :y="caseY(i) - 15" width="30" height="30">
        <PixelIcon :pattern="c.glyph" :px="5" :gap="1" :motion="c.motion" :color="c.color" />
      </foreignObject>
      <text :x="R_TILE_X + TILE + 16" :y="caseY(i) - 3" class="t" :class="{ red: c.denied }">{{ c.title }}</text>
      <text :x="R_TILE_X + TILE + 16" :y="caseY(i) + 15" class="s">{{ c.who }}</text>
      <text v-if="c.price" :x="W" :y="caseY(i) + 5" text-anchor="end" class="price">
        <tspan :fill="MINT">{{ c.price }}</tspan><tspan class="per"> / {{ c.period }}</tspan>
      </text>
      <text v-else :x="W" :y="caseY(i) + 5" text-anchor="end" class="price red">blocked</text>
    </g>
  </svg>
</template>

<style scoped>
.flow { width: 100%; height: auto; overflow: visible; font-family: var(--font); }
.head { fill: var(--g2); font-family: var(--mono); font-size: 11px; text-transform: uppercase; letter-spacing: .06em; }
.caption { fill: var(--g2); font-size: 12px; }

.wire { stroke: rgba(255, 255, 255, 0.2); stroke-width: 1.2; stroke-dasharray: 1 5; transition: stroke 300ms; }
.wire.on { stroke: rgba(134, 239, 172, 0.75); stroke-width: 1.6; stroke-dasharray: 2 5; animation: flow 0.9s linear infinite; }
.wire.deny { stroke: rgba(239, 68, 68, 0.2); }
.wire.deny-on { stroke: rgba(239, 68, 68, 0.6); }
@keyframes flow { to { stroke-dashoffset: -14; } }

.hub { fill: #08100b; stroke: rgba(34, 197, 94, 0.3); transition: stroke 200ms, fill 200ms; }
.hub--deny { stroke: rgba(239, 68, 68, 0.55); fill: #140808; }
.hub__k { fill: var(--fg); font-size: 14px; font-weight: 500; }
.hub__price { font-size: 22px; letter-spacing: -0.02em; }
.hub__per { fill: var(--g1); font-size: 14px; }
.hub__who { fill: var(--g2); font-size: 12px; }

.tile { fill: #0c0c0c; stroke: rgba(255, 255, 255, 0.12); transition: stroke 250ms; }
.node { transition: opacity 300ms; }
.node.dim { opacity: .62; }
.case { cursor: pointer; outline: none; }
.case:hover, .case:focus-visible { opacity: 1; }
.hit { fill: transparent; }
.case:focus-visible .hit { stroke: rgba(255, 255, 255, .3); }
.t { fill: var(--fg); font-size: 14px; font-weight: 500; }
.s { fill: var(--g2); font-size: 12px; }
.price { font-size: 14px; font-weight: 500; }
.per { fill: var(--g2); font-weight: 400; }
.red { fill: #ef4444; }
.pay { transition: fill 150ms; }

@media (prefers-reduced-motion: reduce) {
  .wire.on { animation: none; }
}
</style>
