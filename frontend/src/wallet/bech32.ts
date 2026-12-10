/** Bech32 encoding (BIP-173) for showing Cardano addresses the wallet returns as hex. */
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]

function polymod(values: number[]): number {
  let chk = 1
  for (const v of values) {
    const top = chk >>> 25
    chk = ((chk & 0x1ffffff) << 5) ^ v
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i]!
  }
  return chk
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = []
  for (const c of hrp) out.push(c.charCodeAt(0) >> 5)
  out.push(0)
  for (const c of hrp) out.push(c.charCodeAt(0) & 31)
  return out
}

function toWords(bytes: Uint8Array): number[] {
  let acc = 0
  let bits = 0
  const out: number[] = []
  for (const b of bytes) {
    acc = (acc << 8) | b
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out.push((acc >> bits) & 31)
    }
  }
  if (bits > 0) out.push((acc << (5 - bits)) & 31)
  return out
}

export function bech32Encode(hrp: string, bytes: Uint8Array): string {
  const words = toWords(bytes)
  const mod = polymod([...hrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0]) ^ 1
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >> (5 * (5 - i))) & 31)
  return hrp + '1' + [...words, ...checksum].map((w) => CHARSET[w]).join('')
}

/** Human-readable prefix for a raw Shelley address (header nibble + network id). */
export function addressPrefix(bytes: Uint8Array): string {
  const header = bytes[0] ?? 0
  const isStake = header >> 4 === 0b1110 || header >> 4 === 0b1111
  const testnet = (header & 0x0f) === 0
  return (isStake ? 'stake' : 'addr') + (testnet ? '_test' : '')
}
