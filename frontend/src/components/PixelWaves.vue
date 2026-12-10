<script setup lang="ts">
/**
 * Hero background: a pixel "payment stream". Waves roll in from the right and
 * get clipped at a fixed ceiling — the allowance. Cells that touch the ceiling
 * light up in the accent; everything above it stays empty. Loops forever,
 * pauses when off-screen or in a background tab, static with reduced motion.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'

const props = withDefaults(
  defineProps<{
    cell?: number
    /** Ceiling height as a fraction of the canvas (0 = top). */
    cap?: number
    color?: string
  }>(),
  { cell: 7, cap: 0.3, color: '#22c55e' },
)

const root = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const SHADES = 7

let w = 0, h = 0, cols = 0, rows = 0, dpr = 1
let grain = new Float32Array(0)
let shades: string[] = []
let raf = 0, running = false, last = 0

function rgb(hex: string) {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const
}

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
  cols = Math.ceil(w / props.cell)
  rows = Math.ceil(h / props.cell)
  grain = new Float32Array(cols * rows).map(() => Math.random())
  // dark green → accent, in discrete steps (no smooth gradient)
  const [r, g, b] = rgb(props.color)
  shades = Array.from({ length: SHADES }, (_, i) => {
    const k = 0.12 + (0.88 * i) / (SHADES - 1)
    return `rgb(${Math.round(r * k)},${Math.round(g * k)},${Math.round(b * k)})`
  })
}

/** Wave surface height (0 = top, 1 = bottom) at column x, time t. */
function surface(x: number, t: number) {
  const u = x / w
  return (
    0.52 +
    0.19 * Math.sin(u * 9.0 - t * 0.9) +
    0.09 * Math.sin(u * 23.0 - t * 1.7 + 1.3) +
    0.05 * Math.sin(u * 51.0 - t * 2.6)
  )
}

function draw(ms: number) {
  const cv = canvas.value
  if (!cv) return
  const ctx = cv.getContext('2d')!
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const t = ms / 1000
  const s = props.cell
  const capY = Math.round((props.cap * h) / s)
  const buckets: number[][] = Array.from({ length: SHADES }, () => [])
  const capHits: number[] = []

  for (let c = 0; c < cols; c++) {
    const x = c * s
    // left edge fades out with a dither instead of a hard line
    const edge = Math.max(0, Math.min(1, (x - w * 0.18) / (w * 0.5)))
    const top = Math.round((surface(x, t) * h) / s)
    const clipped = top <= capY
    const start = Math.max(top, capY)
    for (let r = start; r < rows; r++) {
      const n = grain[r * cols + c]!
      const depth = (r - start) / Math.max(1, rows - start)
      const fadeBottom = Math.min(1, (rows - r) / (rows * 0.25))
      const m = edge * fadeBottom
      if (n > m * m * 1.1) continue
      if (r === start && clipped) {
        capHits.push(x, r * s)
        continue
      }
      const v = (1 - depth) * (0.55 + 0.45 * n) * m
      const lvl = Math.max(0, Math.min(SHADES - 1, Math.floor(v * SHADES)))
      buckets[lvl]!.push(x, r * s, v)
    }
  }

  for (let l = 0; l < SHADES; l++) {
    const b = buckets[l]!
    if (!b.length) continue
    ctx.fillStyle = shades[l]!
    ctx.beginPath()
    for (let i = 0; i < b.length; i += 3) {
      const size = Math.max(1, Math.round(s * (0.25 + 0.6 * b[i + 2]!)))
      const off = (s - size) / 2
      ctx.rect(b[i]! + off, b[i + 1]! + off, size, size)
    }
    ctx.fill()
  }

  // the ceiling: a dotted line, with full-size bright cells where waves hit it
  ctx.fillStyle = 'rgba(255,255,255,0.28)'
  for (let c = Math.floor(cols * 0.18); c < cols; c += 2) ctx.fillRect(c * s + s / 2 - 0.5, capY * s + s / 2 - 0.5, 1, 1)
  ctx.fillStyle = props.color
  ctx.beginPath()
  for (let i = 0; i < capHits.length; i += 2) ctx.rect(capHits[i]! + 1, capHits[i + 1]! + 1, s - 2, s - 2)
  ctx.fill()
}

function loop(now: number) {
  if (!running) return
  raf = requestAnimationFrame(loop)
  if (now - last < 33) return // ~30 fps is plenty
  last = now
  draw(now)
}
const start = () => { if (!running) { running = true; raf = requestAnimationFrame(loop) } }
const stop = () => { running = false; cancelAnimationFrame(raf) }

let ro: ResizeObserver | undefined
let io: IntersectionObserver | undefined
const onVisibility = () => (document.hidden ? stop() : start())

onMounted(() => {
  setup()
  draw(performance.now())
  ro = new ResizeObserver(() => { setup(); draw(performance.now()) })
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
