import type { Directive } from 'vue'

/** v-reveal: fades an element in the first time it scrolls into view. v-reveal="120" adds a delay in ms. */
export const reveal: Directive<HTMLElement, number | undefined> = {
  mounted(el, binding) {
    el.dataset.reveal = ''
    if (binding.value) el.style.transitionDelay = `${binding.value}ms`
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e?.isIntersecting) return
        el.classList.add('in')
        io.disconnect()
      },
      { threshold: 0.15 },
    )
    io.observe(el)
  },
}
