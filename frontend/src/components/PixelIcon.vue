<script setup lang="ts">
/**
 * Pixel icon: a small grid of rounded cells in one accent colour that lightens
 * towards the lower-right corner. Lit cells shimmer softly (each with its own
 * phase, so it never looks like a loop); empty cells stay as a faint grid.
 *
 * The pattern is either given (rows of digits 0–3) or generated from a seed,
 * mirrored left/right so every generated icon is symmetric.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { PixelMotion } from '@/lib/pixel'

const props = withDefaults(
  defineProps<{
    color?: string
    /** Rows of digits: 0 empty, 1 dim, 2 mid, 3 full. */
    pattern?: string[]
    /** Used to generate a pattern when none is given. */
    seed?: string
    size?: number
    px?: number
    motion?: PixelMotion
  }>(),
  { color: '#22c55e', size: 7, px: 6, motion: 'shimmer' },
)

const root = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)

/** Small deterministic PRNG (mulberry32) seeded from a string. */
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
  if (props.pattern) {
    const rows = props.pattern.length
    const cols = Math.max(...props.pattern.map((r) => r.length))
    const lv = props.pattern.flatMap((r) => Array.from({ length: cols }, (_, c) => Number(r[c] ?? 0) / 3))
    const rnd = prng(props.pattern.join(''))
    return { rows, cols, lv, ph: lv.map(() => rnd() * Math.PI * 2) }
  }
  const n = props.size
  const rnd = prng(props.seed ?? 'allowance')
  const lv = new Array<number>(n * n).fill(0)
  const ph = new Array<number>(n * n).fill(0)
  for (let r = 0; r < n; r++)
    for (let c = 0; c < Math.ceil(n / 2); c++) {
      const v = rnd()
      const level = v < 0.32 ? 0 : v < 0.52 ? 1 / 3 : v < 0.76 ? 2 / 3 : 1
      const p = rnd() * Math.PI * 2
      lv[r * n + c] = lv[r * n + n - 1 - c] = level
      ph[r * n + c] = p
      ph[r * n + n - 1 - c] = p + 1.1
    }
  return { rows: n, cols: n, lv, ph }
})

const gap = computed(() => Math.max(1, Math.round(props.px / 5)))
const w = computed(() => grid.value.cols * props.px + (grid.value.cols - 1) * gap.value)
const h = computed(() => grid.value.rows * props.px + (grid.value.rows - 1) * gap.value)

function rgb(hex: string) {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const
}

/** Brightness multiplier for a lit cell at time t. */
function motion(r: number, c: number, phase: number, t: number) {
  const { rows, cols } = grid.value
  switch (props.motion) {
    case 'shimmer':
      return 0.62 + 0.38 * (0.5 + 0.5 * Math.sin(t * 1.9 + phase)) * (0.5 + 0.5 * Math.sin(t * 0.83 + phase * 2.1 + r * 0.5))
    case 'sweep': {
      // a soft diagonal band of light crossing every ~3 s
      const d = (c + r) / (rows + cols - 2)
      const pos = ((t / 3) % 1) * 1.6 - 0.3
      const band = Math.max(0, 1 - Math.abs(d - pos) / 0.22)
      return 0.6 + 0.25 * (0.5 + 0.5 * Math.sin(t * 1.7 + phase)) + 0.35 * band
    }
    case 'pulse':
      return 0.65 + 0.35 * Math.sin(t * 1.3 - Math.hypot(r - rows / 2, c - cols / 2) * 0.7)
    default:
      return 1
  }
}

function draw(now: number) {
  const cv = canvas.value
  if (!cv) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const W = w.value, H = h.value
  if (cv.width !== Math.round(W * dpr)) {
    cv.width = Math.round(W * dpr)
    cv.height = Math.round(H * dpr)
  }
  const ctx = cv.getContext('2d')!
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, W, H)
  const t = now / 1000
  const [R, G, B] = rgb(props.color)
  const { rows, cols, lv, ph } = grid.value
  const s = props.px, g = gap.value
  const radius = Math.min(2.5, s / 4)
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c
      const base = lv[i]!
      ctx.beginPath()
      ctx.roundRect(c * (s + g), r * (s + g), s, s, radius)
      if (base === 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.045)'
      } else {
        const v = Math.min(1, base * motion(r, c, ph[i]!, t))
        // lighten towards the lower-right corner, more on bright cells
        const k = ((r + c) / (rows + cols - 2)) * 0.5 * v
        const mix = (x: number) => Math.round(x + (255 - x) * k)
        ctx.fillStyle = `rgba(${mix(R)},${mix(G)},${mix(B)},${0.18 + 0.82 * v})`
      }
      ctx.fill()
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
watch(() => [props.pattern, props.seed, props.color, props.px], () => draw(performance.now() - t0))
onBeforeUnmount(() => { stop(); io?.disconnect() })
</script>

<template>
  <span ref="root" class="pixel-icon" :style="{ width: w + 'px', height: h + 'px' }" aria-hidden="true">
    <canvas ref="canvas" :style="{ width: w + 'px', height: h + 'px' }" />
  </span>
</template>

<style scoped>
.pixel-icon { display: inline-block; flex: none; }
.pixel-icon canvas { display: block; }
</style>
