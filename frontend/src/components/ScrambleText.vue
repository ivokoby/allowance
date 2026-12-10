<script setup lang="ts">
/**
 * Decoding text: each character cycles through random glyphs and locks into
 * place left to right, until the word is built. Starts when it scrolls into
 * view. Screen readers get the final text immediately.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'

const props = withDefaults(
  defineProps<{
    text: string
    /** ms before the first character locks */
    delay?: number
    /** ms between characters locking */
    stagger?: number
    glyphs?: string
  }>(),
  { delay: 150, stagger: 70, glyphs: 'abcdefghijklmnopqrstuvwxyz#%&*+=<>/' },
)

const root = ref<HTMLElement | null>(null)
const shown = ref(props.text.replace(/\S/g, ' '))
let raf = 0
let io: IntersectionObserver | undefined

const rand = () => props.glyphs[Math.floor(Math.random() * props.glyphs.length)]!

function run() {
  const start = performance.now()
  let lastSwap = 0
  const tick = (now: number) => {
    const elapsed = now - start
    if (now - lastSwap < 45) {
      raf = requestAnimationFrame(tick)
      return
    }
    lastSwap = now
    let done = true
    shown.value = Array.from(props.text, (ch, i) => {
      if (ch === ' ') return ' '
      const lockAt = props.delay + i * props.stagger
      if (elapsed >= lockAt) return ch
      done = false
      // characters wake up shortly before they lock
      return elapsed >= lockAt - props.stagger * 4 ? rand() : ' '
    }).join('')
    if (!done) raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
}

onMounted(() => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    shown.value = props.text
    return
  }
  io = new IntersectionObserver(([e]) => {
    if (!e?.isIntersecting) return
    io?.disconnect()
    run()
  })
  io.observe(root.value!)
})
onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  io?.disconnect()
})
</script>

<template>
  <span ref="root" class="scramble" :aria-label="text"><span aria-hidden="true">{{ shown }}</span></span>
</template>

<style scoped>
.scramble { white-space: pre-wrap; }
</style>
