<script setup lang="ts">
/** Allowance mark: a 4×4 ring of pixels with a light running around it, non-stop. */
import PixelIcon from './PixelIcon.vue'
import { GLYPHS } from '@/lib/pixel'

withDefaults(defineProps<{ px?: number; label?: boolean }>(), { px: 5, label: true })
</script>

<template>
  <span class="brand">
    <PixelIcon :pattern="GLYPHS.mark" :px="px" :gap="Math.max(1, Math.round(px / 4))" motion="orbit" :speed="0.55" color="#22c55e" />
    <span v-if="label" class="brand__name">Allowance</span>
  </span>
</template>

<style scoped>
.brand { display: inline-flex; align-items: center; gap: 10px; }
.brand__name { font-family: var(--serif); font-style: italic; font-size: 21px; line-height: 1; letter-spacing: -0.01em; }
</style>
