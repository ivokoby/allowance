<script setup lang="ts">
/**
 * Decoding text: each character cycles through random glyphs and locks into
 * place left to right, until the word is built. Starts when it scrolls into
 * view. The real text is always in the page (it holds the layout and is what
 * screen readers, search engines and a browser without animation frames get);
 * the animation is drawn on top of it and always ends on the full text.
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
/** null = show the real text. */
const shown = ref<string | null>(null)
let raf = 0
let safety: ReturnType<typeof setTimeout> | undefined
let io: IntersectionObserver | undefined

const rand = () => props.glyphs[Math.floor(Math.random() * props.glyphs.length)]!
const finish = () => {
  cancelAnimationFrame(raf)
  shown.value = null
}

function run() {
  const start = performance.now()
  let lastSwap = 0
  // Animation frames stop in a background tab or a headless browser: a timer still ends it.
  safety = setTimeout(finish, props.delay + props.text.length * props.stagger + 500)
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
      return elapsed >= lockAt - props.stagger * 4 ? rand() : ' '
    }).join('')
    if (done) finish()
    else raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
}

onMounted(() => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden) return
  // Blank before the first paint, so the word is never seen whole and then scrambled.
  shown.value = props.text.replace(/\S/g, ' ')
  const box = root.value!.getBoundingClientRect()
  if (box.top < window.innerHeight && box.bottom > 0) return run()
  io = new IntersectionObserver(([e]) => {
    if (!e?.isIntersecting) return
    io?.disconnect()
    run()
  })
  io.observe(root.value!)
})
onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  clearTimeout(safety)
  io?.disconnect()
})
</script>

<template>
  <span ref="root" class="scramble">
    <span :class="{ ghost: shown !== null }">{{ text }}</span>
    <span v-if="shown !== null" class="over" aria-hidden="true">{{ shown }}</span>
  </span>
</template>

<style scoped>
.scramble { position: relative; display: inline-block; white-space: pre-wrap; }
.ghost { opacity: 0; }
.over { position: absolute; inset: 0; white-space: pre; }
</style>
