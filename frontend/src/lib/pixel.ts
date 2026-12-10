/**
 * How a pixel icon moves. Every motion loops forever:
 *  orbit   a light runs around the outer ring, the inside breathes
 *  scan    a bright line sweeps top → bottom
 *  rain    drops fall down each column at their own speed
 *  ripple  rings expand from the centre
 *  shimmer every cell twinkles on its own phase
 *  beat    a double pulse, like a heartbeat
 *  blink   on / off, for something rejected
 *  still   no motion
 */
export type PixelMotion = 'orbit' | 'scan' | 'rain' | 'ripple' | 'shimmer' | 'beat' | 'blink' | 'still'

/** Hand-drawn 5×5 glyphs (0 empty · 1 dim · 2 mid · 3 full). */
export const GLYPHS = {
  vault: ['33333', '30003', '30203', '30003', '33333'],
  mark: ['3333', '3003', '3003', '3333'],
  person: ['01310', '01310', '00200', '13331', '33333'],
  building: ['33333', '31313', '33333', '31313', '33333'],
  dao: ['30003', '02020', '00300', '02020', '30003'],
  play: ['02000', '03300', '03330', '03300', '02000'],
  heart: ['03030', '33333', '33333', '03330', '00300'],
  star: ['00300', '03330', '33333', '03330', '03030'],
  robot: ['00300', '33333', '31313', '33333', '02020'],
  server: ['33333', '00000', '33333', '00000', '33333'],
  payroll: ['00300', '03330', '33333', '03330', '00300'],
  blocked: ['30003', '03030', '00300', '03030', '30003'],
  check: ['00000', '00003', '30030', '03300', '00000'],
  coin: ['03330', '32223', '32323', '32223', '03330'],
  bell: ['00300', '03330', '03330', '33333', '00300'],
  shield: ['33333', '33333', '32323', '03330', '00300'],
  wallet: ['33330', '30003', '30033', '30003', '33333'],
} as const
