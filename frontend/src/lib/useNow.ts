import { onBeforeUnmount, onMounted, ref } from 'vue'

/** A clock that ticks every `ms` while the component is mounted. */
export function useNow(ms = 1000) {
  const now = ref(Date.now())
  let id: ReturnType<typeof setInterval> | undefined
  onMounted(() => (id = setInterval(() => (now.value = Date.now()), ms)))
  onBeforeUnmount(() => clearInterval(id))
  return now
}
