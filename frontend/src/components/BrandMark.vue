<script setup lang="ts">
/**
 * Allowance mark: a 7×7 pixel meter. Columns of payments keep rising like a
 * slow wave and stop at the top row — the allowance. When a column reaches it,
 * that cell flashes mint; then the column drains and starts the next period.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'

const props = withDefaults(defineProps<{ px?: number; gap?: number; label?: boolean; animate?: boolean }>(), {
  px: 3,
  gap: 1,
  label: true,
  animate: true,
})

const N = 7
const canvas = ref<HTMLCanvasElement | null>(null)
const size = N * props.px + (N - 1) * props.gap

const CAP_DIM = 'rgba(250,250,250,0.28)'
const CAP_HIT = '#d9fbe6'
const BODY = ['#0f5a2b', '#178a40', '#22c55e', '#4ade80'] // bottom → top
const EMPTY = 'rgba(255,255,255,0.06)'

let raf = 0
let last = 0
const reduce = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Height (0..N-1) of column c at time t: a sawtooth that rises, holds at the cap, drains. */
function height(c: number, t: number) {
  const period = 2.6
  const p = (((t / period + c * 0.11) % 1) + 1) % 1
  if (p < 0.62) return Math.floor((p / 0.62) * (N - 1) + 0.0001) // rising
  if (p < 0.8) return N - 1 // holding at the cap
  return Math.max(0, Math.round((1 - (p - 0.8) / 0.2) * (N - 1))) // draining
}

function draw(now: number) {
  const cv = canvas.value
  if (!cv) return
  const dpr = window.devicePixelRatio || 1
  if (cv.width !== Math.round(size * dpr)) {
    cv.width = Math.round(size * dpr)
    cv.height = Math.round(size * dpr)
  }
  const ctx = cv.getContext('2d')!
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, size, size)
  const t = now / 1000
  const step = props.px + props.gap
  for (let c = 0; c < N; c++) {
    const hgt = reduce || !props.animate ? [3, 4, 6, 5, 6, 4, 3][c]! : height(c, t)
    for (let r = 0; r < N; r++) {
      // r = 0 is the bottom row, r = N-1 the cap
      const y = (N - 1 - r) * step
      const x = c * step
      let fill = EMPTY
      if (r === N - 1) fill = hgt >= N - 1 ? CAP_HIT : CAP_DIM
      else if (r < hgt) fill = BODY[Math.min(BODY.length - 1, Math.floor((r / (N - 2)) * BODY.length))]!
      ctx.fillStyle = fill
      ctx.fillRect(x, y, props.px, props.px)
    }
  }
}

function loop(now: number) {
  raf = requestAnimationFrame(loop)
  if (now - last < 70) return // stepped motion reads as "pixel", not smooth
  last = now
  draw(now)
}

onMounted(() => {
  draw(performance.now())
  if (!reduce && props.animate) raf = requestAnimationFrame(loop)
})
onBeforeUnmount(() => cancelAnimationFrame(raf))
</script>

<template>
  <span class="brand">
    <canvas ref="canvas" :style="{ width: size + 'px', height: size + 'px' }" aria-hidden="true" />
    <span v-if="label" class="brand__name">Allowance</span>
  </span>
</template>

<style scoped>
.brand { display: inline-flex; align-items: center; gap: 10px; }
.brand canvas { display: block; image-rendering: pixelated; }
.brand__name { font-family: var(--serif); font-style: italic; font-size: 21px; line-height: 1; letter-spacing: -0.01em; }
</style>
