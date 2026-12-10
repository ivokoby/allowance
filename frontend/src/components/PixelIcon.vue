<script setup lang="ts">
/**
 * Pixel icon: a small grid of rounded cells in one accent colour, lighter
 * towards the lower-right corner. The glyph is given as rows of digits
 * (0 empty · 1 dim · 2 mid · 3 full) or generated from a seed (mirrored, so it
 * is symmetric). A motion keeps it alive in a loop — see PixelMotion.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { PixelMotion } from '@/lib/pixel'

const props = withDefaults(
  defineProps<{
    color?: string
    pattern?: readonly string[]
    seed?: string
    size?: number
    px?: number
    gap?: number
    motion?: PixelMotion
    /** Speed multiplier for the motion. */
    speed?: number
  }>(),
  { color: '#22c55e', size: 5, px: 6, motion: 'shimmer', speed: 1 },
)

const root = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)

function prng(seed: string) {
  let a = 0x9e3779b9
  for (const ch of seed) a = Math.imul(a ^ ch.charCodeAt(0), 0x85ebca6b) >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const grid = computed(() => {
  let rows: number, cols: number, lv: number[]
  if (props.pattern) {
    rows = props.pattern.length
    cols = Math.max(...props.pattern.map((r) => r.length))
    lv = props.pattern.flatMap((r) => Array.from({ length: cols }, (_, c) => Number(r[c] ?? 0) / 3))
  } else {
    rows = cols = props.size
    const rnd = prng(props.seed ?? 'allowance')
    lv = new Array<number>(rows * cols).fill(0)
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < Math.ceil(cols / 2); c++) {
        const v = rnd()
        lv[r * cols + c] = lv[r * cols + cols - 1 - c] = v < 0.32 ? 0 : v < 0.52 ? 1 / 3 : v < 0.76 ? 2 / 3 : 1
      }
  }
  const rnd = prng((props.pattern ?? []).join('') + (props.seed ?? ''))
  const ph = lv.map(() => rnd() * Math.PI * 2)
  // outer ring, clockwise, for the orbit motion
  const ring: number[] = []
  for (let c = 0; c < cols; c++) ring.push(c)
  for (let r = 1; r < rows; r++) ring.push(r * cols + cols - 1)
  for (let c = cols - 2; c >= 0; c--) ring.push((rows - 1) * cols + c)
  for (let r = rows - 2; r > 0; r--) ring.push(r * cols)
  const ringPos = new Map(ring.map((idx, k) => [idx, k]))
  return { rows, cols, lv, ph, ringPos, ringLen: ring.length }
})

const gapPx = computed(() => props.gap ?? Math.max(1, Math.round(props.px / 5)))
const w = computed(() => grid.value.cols * props.px + (grid.value.cols - 1) * gapPx.value)
const h = computed(() => grid.value.rows * props.px + (grid.value.rows - 1) * gapPx.value)

const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const
}

/** Brightness (0..1) of cell (r, c) whose resting level is `b`, at time t. */
function level(r: number, c: number, i: number, b: number, t: number): number {
  const { rows, cols, ph, ringPos, ringLen } = grid.value
  const p = ph[i]!
  switch (props.motion) {
    case 'orbit': {
      const k = ringPos.get(i)
      const head = (t * 6) % ringLen
      if (k === undefined) return b * (0.55 + 0.45 * Math.sin(t * 2.2 + p)) // inside breathes
      let d = head - k
      if (d < 0) d += ringLen
      const trail = d < 4 ? 1 - d / 4 : 0
      return Math.max(b * 0.32, trail)
    }
    case 'scan': {
      const pos = ((t * 0.7) % 1) * (rows + 2) - 1
      const d = Math.abs(r - pos)
      const glow = d < 1.2 ? 1 - d / 1.2 : 0
      return b > 0 ? b * 0.45 + glow * 0.55 : glow * 0.35
    }
    case 'rain': {
      const speed = 3 + ((c * 7 + 3) % 5) * 0.6
      const head = ((t * speed + p * 2) % (rows + 3)) - 1
      const d = head - r
      const trail = d >= 0 && d < 2.5 ? 1 - d / 2.5 : 0
      return b > 0 ? b * 0.4 + trail * 0.6 : trail * 0.4
    }
    case 'ripple': {
      const d = Math.hypot(r - (rows - 1) / 2, c - (cols - 1) / 2)
      const wave = Math.max(0, Math.sin(d * 1.8 - t * 4))
      return b > 0 ? b * (0.4 + 0.6 * wave) : wave * 0.22
    }
    case 'beat': {
      const x = (t * 1.1) % 1
      const pulse = Math.max(Math.exp(-((x - 0.1) ** 2) / 0.002), 0.7 * Math.exp(-((x - 0.28) ** 2) / 0.002))
      return b * (0.5 + 0.5 * pulse)
    }
    case 'blink':
      return b * ((t * 1.2) % 1 < 0.55 ? 1 : 0.3)
    case 'shimmer':
      return b * (0.4 + 0.6 * (0.5 + 0.5 * Math.sin(t * 3.1 + p)) * (0.6 + 0.4 * Math.sin(t * 1.3 + p * 1.7)))
    default:
      return b
  }
}

function draw(now: number) {
  const cv = canvas.value
  if (!cv) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const W = w.value, H = h.value
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr)
    cv.height = Math.round(H * dpr)
  }
  const ctx = cv.getContext('2d')!
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, W, H)
  const t = (now / 1000) * props.speed
  const [R, G, B] = rgb(props.color)
  const { rows, cols, lv } = grid.value
  const s = props.px, g = gapPx.value
  const radius = Math.min(2, s / 4)
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c
      const v = Math.min(1, Math.max(0, level(r, c, i, lv[i]!, t)))
      ctx.beginPath()
      ctx.roundRect(c * (s + g), r * (s + g), s, s, radius)
      // every cell keeps the same faint base, so the grid reads evenly
      ctx.fillStyle = 'rgba(255,255,255,0.05)'
      ctx.fill()
      if (v > 0.02) {
        const k = ((r + c) / Math.max(1, rows + cols - 2)) * 0.5 * v
        const mix = (x: number) => Math.round(x + (255 - x) * k)
        ctx.fillStyle = `rgba(${mix(R)},${mix(G)},${mix(B)},${v})`
        ctx.fill()
      }
    }
}

let raf = 0, running = false, last = 0
const t0 = performance.now() - 2000
function loop(now: number) {
  if (!running) return
  raf = requestAnimationFrame(loop)
  if (now - last < 40) return
  last = now
  draw(now - t0)
}
const start = () => { if (!running && props.motion !== 'still') { running = true; raf = requestAnimationFrame(loop) } }
const stop = () => { running = false; cancelAnimationFrame(raf) }

let io: IntersectionObserver | undefined
onMounted(() => {
  draw(performance.now() - t0)
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  io = new IntersectionObserver(([e]) => (e?.isIntersecting ? start() : stop()))
  io.observe(root.value!)
})
watch(
  () => [props.pattern, props.seed, props.color, props.px, props.motion],
  () => {
    draw(performance.now() - t0)
    if (props.motion === 'still') stop()
  },
)
onBeforeUnmount(() => { stop(); io?.disconnect() })
</script>

<template>
  <span ref="root" class="pixel-icon" :style="{ width: w + 'px', height: h + 'px' }" aria-hidden="true">
    <canvas ref="canvas" :style="{ width: w + 'px', height: h + 'px' }" />
  </span>
</template>

<style scoped>
.pixel-icon { display: inline-block; flex: none; vertical-align: middle; }
.pixel-icon canvas { display: block; }
</style>
