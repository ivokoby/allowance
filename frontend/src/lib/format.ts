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
  return s.length > head + tail + 1 ? `${s.slice(0, head)}…${tail > 0 ? s.slice(-tail) : ''}` : s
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

/** A countdown: "02:13" under an hour, then "5 h", "29 days". */
export function formatCountdown(ms: number): string {
  if (ms <= 0) return '00:00'
  if (ms < 3_600_000) {
    const total = Math.ceil(ms / 1000)
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
  }
  if (ms < 86_400_000) return `${Math.ceil(ms / 3_600_000)} h`
  const d = Math.round(ms / 86_400_000)
  return `${d} day${d === 1 ? '' : 's'}`
}

/** "just now", "4 min ago", "3 h ago", then the date. */
export function formatAgo(at: number, now = Date.now()): string {
  const ms = now - at
  if (ms < 45_000) return 'just now'
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min ago`
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} h ago`
  return formatDate(at)
}

export function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/** "12.5" → 12_500_000 units (6 decimals); null when it is not a positive amount. */
export function parseUnits(text: string, decimals = 6): bigint | null {
  const t = text.trim()
  if (!new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(t)) return null
  const [whole, frac = ''] = t.split('.')
  const v = BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0'))
  return v > 0n ? v : null
}

/** Save rows as a CSV file (values are quoted; a spreadsheet opens it as is). */
export function downloadCsv(name: string, header: string[], rows: (string | number)[][]) {
  const cell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`
  const text = [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
