<script setup lang="ts">
/**
 * Allowance mark: a pixel "A" whose crossbar runs the full width — the limit.
 * Cells shimmer softly in green.
 */
import PixelIcon from './PixelIcon.vue'
import type { PixelMotion } from '@/lib/pixel'

withDefaults(defineProps<{ px?: number; label?: boolean; motion?: PixelMotion }>(), {
  px: 4,
  label: true,
  motion: 'shimmer',
})

const MARK = [
  '0023200',
  '0030300',
  '0220220',
  '0300030',
  '3333333',
  '2000002',
  '3100013',
]
</script>

<template>
  <span class="brand">
    <PixelIcon :pattern="MARK" :px="px" :motion="motion" color="#22c55e" />
    <span v-if="label" class="brand__name">Allowance</span>
  </span>
</template>

<style scoped>
.brand { display: inline-flex; align-items: center; gap: 10px; }
.brand__name { font-family: var(--serif); font-style: italic; font-size: 21px; line-height: 1; letter-spacing: -0.01em; }
</style>
