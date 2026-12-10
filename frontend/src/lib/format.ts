/** Display helpers. Token amounts are integers with `decimals` implied decimals. */
export function formatUnits(amount: bigint, decimals = 6, maxFraction = 2): string {
  const neg = amount < 0n
  const abs = neg ? -amount : amount
  const base = 10n ** BigInt(decimals)
  const whole = abs / base
  let frac = (abs % base).toString().padStart(decimals, '0').slice(0, maxFraction).replace(/0+$/, '')
  const s = whole.toLocaleString('en-US') + (frac ? '.' + frac : '')
  return (neg ? '−' : '') + s
}

export const ada = (lovelace: bigint) => formatUnits(lovelace, 6)

/** An error's message, cut before the script evaluation details. */
export function chainMessage(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return m.split(/\. (?=withdrawal|spend|mint|publish)/)[0]!.replace(/\.?$/, '.')
}

export function shortHash(s: string, head = 10, tail = 6): string {
  return s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s
}

const UNITS: [number, string][] = [
  [86_400_000, 'day'],
  [3_600_000, 'hour'],
  [60_000, 'minute'],
]

/** "30 days", "5 minutes". */
export function formatInterval(ms: number): string {
  for (const [size, name] of UNITS) {
    if (ms >= size && ms % size === 0) {
      const n = ms / size
      return `${n} ${name}${n === 1 ? '' : 's'}`
    }
  }
  return `${Math.round(ms / 1000)} seconds`
}

/** "in 3 days", "in 4 min", "now". */
export function formatIn(ms: number): string {
  if (ms <= 0) return 'now'
  if (ms < 60_000) return `in ${Math.ceil(ms / 1000)} s`
  if (ms < 3_600_000) return `in ${Math.ceil(ms / 60_000)} min`
  if (ms < 86_400_000) return `in ${Math.ceil(ms / 3_600_000)} h`
  const d = Math.round(ms / 86_400_000)
  return `in ${d} day${d === 1 ? '' : 's'}`
}

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' })
}
