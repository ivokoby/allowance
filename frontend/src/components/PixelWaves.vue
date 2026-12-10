<script setup lang="ts">
/**
 * Hero background: soft folds of fabric rendered as a halftone — a grid of
 * small round dots whose size and tone follow the surface. Light catches the
 * crest of each fold (bright mint), valleys sink into near-black green.
 * The left edge dissolves with a random dither so text stays readable.
 * Loops forever; pauses off-screen / in background tabs; static with reduced motion.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'

const props = withDefaults(
  defineProps<{
    /** Grid pitch in CSS px — smaller means finer dots. */
    cell?: number
    /** Width fraction (from the left) over which the field dissolves. */
    dissolve?: number
  }>(),
  { cell: 5, dissolve: 0.45 },
)

const root = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)

// Tone ramp: valley → body → crest highlight. Discrete steps, no smooth gradient.
const RAMP = ['#03140a', '#06301a', '#0b5a2c', '#12863f', '#1fb253', '#3ddc73', '#7ef0a3', '#c6fbd8']
const LEVELS = RAMP.length

let w = 0, h = 0, cols = 0, rows = 0, dpr = 1
let grain = new Float32Array(0)
let raf = 0, running = false, last = 0

function setup() {
  const el = root.value, cv = canvas.value
  if (!el || !cv) return
  dpr = Math.min(window.devicePixelRatio || 1, 2)
  w = el.clientWidth
  h = el.clientHeight
  cv.width = Math.round(w * dpr)
  cv.height = Math.round(h * dpr)
  cv.style.width = `${w}px`
  cv.style.height = `${h}px`
  cols = Math.ceil(w / props.cell) + 1
  rows = Math.ceil(h / props.cell) + 1
  grain = new Float32Array(cols * rows).map(() => Math.random())
}

const smooth = (v: number) => v * v * (3 - 2 * v)

/**
 * Surface brightness (0..1) at (x, y). Two diagonal fold families, each bent by
 * a slow low-frequency warp, so the ridges curve like draped cloth.
 */
function surface(x: number, y: number, t: number) {
  const nx = x / 700
  const ny = y / 700
  // slow domain warp: bends straight ridges into draped curves
  const wx = nx + 0.5 * Math.sin(ny * 2.4 + t * 0.19) + 0.1 * Math.sin(ny * 6.1 - t * 0.31)
  const wy = ny + 0.42 * Math.sin(nx * 2.9 - t * 0.15)
  // main folds run diagonally (top-left → bottom-right)
  const a = Math.sin((wx * 0.75 + wy * 1.3) * 8.2 + t * 0.4)
  // secondary folds, shallower angle, slower
  const b = Math.sin((wx * 1.3 - wy * 0.45) * 4.1 - t * 0.24 + 1.7)
  const v = 0.5 + 0.38 * a + 0.17 * b
  // light from the upper left: crests become highlights, valleys sink
  const k = smooth(Math.min(1, Math.max(0, v)))
  return Math.pow(k, 1.5)
}

function draw(ms: number) {
  const cv = canvas.value
  if (!cv) return
  const ctx = cv.getContext('2d')!
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const t = ms / 1000
  const s = props.cell
  const maxR = s * 0.56
  const dw = w * props.dissolve
  const buckets: number[][] = Array.from({ length: LEVELS }, () => [])

  for (let r = 0; r < rows; r++) {
    const y = r * s
    const fadeY = Math.min(1, y / (h * 0.1), (h - y) / (h * 0.22))
    for (let c = 0; c < cols; c++) {
      const x = c * s
      const n = grain[r * cols + c]!
      const m = Math.max(0, Math.min(1, (x - w * 0.22) / dw)) * fadeY
      if (n > m * m * 1.15) continue // dithered edge
      let v = surface(x, y, t)
      v = v * (0.86 + 0.14 * n) * (0.5 + 0.5 * m)
      const radius = maxR * (0.18 + 0.82 * v)
      if (radius < 0.35) continue
      const lvl = Math.min(LEVELS - 1, Math.floor(v * LEVELS))
      buckets[lvl]!.push(x + s / 2, y + s / 2, radius)
    }
  }

  for (let l = 0; l < LEVELS; l++) {
    const b = buckets[l]!
    if (!b.length) continue
    ctx.fillStyle = RAMP[l]!
    ctx.beginPath()
    for (let i = 0; i < b.length; i += 3) {
      const x = b[i]!, y = b[i + 1]!, rr = b[i + 2]!
      ctx.moveTo(x + rr, y)
      ctx.arc(x, y, rr, 0, Math.PI * 2)
    }
    ctx.fill()
  }
}

function loop(now: number) {
  if (!running) return
  raf = requestAnimationFrame(loop)
  if (now - last < 40) return // ~25 fps: smooth enough for slow cloth, easy on battery
  last = now
  draw(now + 6000)
}
const start = () => { if (!running) { running = true; raf = requestAnimationFrame(loop) } }
const stop = () => { running = false; cancelAnimationFrame(raf) }

let ro: ResizeObserver | undefined
let io: IntersectionObserver | undefined
const onVisibility = () => (document.hidden ? stop() : start())

onMounted(() => {
  setup()
  draw(performance.now() + 6000)
  ro = new ResizeObserver(() => { setup(); draw(performance.now() + 6000) })
  ro.observe(root.value!)
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  io = new IntersectionObserver(([e]) => (e?.isIntersecting && !document.hidden ? start() : stop()))
  io.observe(root.value!)
  document.addEventListener('visibilitychange', onVisibility)
})

onBeforeUnmount(() => {
  stop()
  ro?.disconnect()
  io?.disconnect()
  document.removeEventListener('visibilitychange', onVisibility)
})
</script>

<template>
  <div ref="root" class="waves" aria-hidden="true"><canvas ref="canvas" /></div>
</template>

<style scoped>
.waves { position: absolute; pointer-events: none; }
.waves canvas { display: block; }
</style>
