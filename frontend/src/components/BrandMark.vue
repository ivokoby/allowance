<script setup lang="ts">
/** Allowance mark: a pixel ring (a coin) with a bar across it — the limit. */
withDefaults(defineProps<{ px?: number; label?: boolean }>(), { px: 3, label: true })

// 1 = coin, 2 = limit bar. 7 × 7.
const SHAPE = [
  [0, 0, 1, 1, 1, 0, 0],
  [0, 1, 0, 0, 0, 1, 0],
  [1, 0, 0, 0, 0, 0, 1],
  [2, 2, 2, 2, 2, 2, 2],
  [1, 0, 0, 0, 0, 0, 1],
  [0, 1, 0, 0, 0, 1, 0],
  [0, 0, 1, 1, 1, 0, 0],
]
const cells = SHAPE.flatMap((row, y) => row.map((v, x) => ({ x, y, v })).filter((c) => c.v))
</script>

<template>
  <span class="brand">
    <svg :width="7 * px + 6" :height="7 * px + 6" :viewBox="`0 0 ${7 * px + 6} ${7 * px + 6}`" aria-hidden="true" shape-rendering="crispEdges">
      <rect
        v-for="(c, i) in cells"
        :key="i"
        :x="c.x * (px + 1)"
        :y="c.y * (px + 1)"
        :width="px"
        :height="px"
        :class="c.v === 2 ? 'bar' : 'coin'"
        :style="{ animationDelay: `${(c.x + c.y) * 70}ms` }"
      />
    </svg>
    <span v-if="label" class="brand__name">Allowance</span>
  </span>
</template>

<style scoped>
.brand { display: inline-flex; align-items: center; gap: 10px; }
.brand__name { font-size: 14px; font-weight: 500; letter-spacing: -0.01em; }
.coin { fill: var(--fg); }
.bar { fill: var(--c-token); animation: blink 2.4s steps(1) infinite; }
@keyframes blink { 0%, 100% { opacity: 1; } 50% { opacity: .55; } }
</style>
