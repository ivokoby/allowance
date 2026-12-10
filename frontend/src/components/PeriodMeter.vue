<script setup lang="ts">
/** "Spent this period" as a row of cells: filled = charged, empty = still chargeable. */
import { computed } from 'vue'

const props = withDefaults(defineProps<{ spent: bigint; limit: bigint; cells?: number; color?: string }>(), {
  cells: 24,
  color: 'var(--c-merchant)',
})

const filled = computed(() => {
  if (props.limit <= 0n) return 0
  const ratio = Number((props.spent * 1000n) / props.limit) / 1000
  return Math.min(props.cells, Math.round(ratio * props.cells))
})
</script>

<template>
  <div class="meter" role="meter" :aria-valuenow="Number(spent)" aria-valuemin="0" :aria-valuemax="Number(limit)">
    <i v-for="i in cells" :key="i" :style="i <= filled ? { background: color } : undefined" />
  </div>
</template>

<style scoped>
.meter { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 2px; height: 10px; }
.meter i { background: var(--g4); border-radius: 1px; transition: background-color 300ms var(--ease); }
</style>
