/**
 * Tiny CBOR reader — just enough to decode what a CIP-30 wallet returns from
 * `getBalance()` (a Cardano `Value`). Kept dependency-free so the wallet module
 * works before (or without) loading MeshJS.
 */
export type Cbor = bigint | Uint8Array | string | Cbor[] | Map<Cbor, Cbor> | boolean | null

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 ? '0' + hex : hex
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return out
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function decodeCbor(input: string | Uint8Array): Cbor {
  const buf = typeof input === 'string' ? hexToBytes(input) : input
  let pos = 0

  const byte = () => {
    if (pos >= buf.length) throw new Error('CBOR: unexpected end of input')
    return buf[pos++]!
  }

  const length = (info: number): bigint => {
    if (info < 24) return BigInt(info)
    const size = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : -1
    if (size < 0) throw new Error(`CBOR: unsupported length encoding ${info}`)
    let n = 0n
    for (let i = 0; i < size; i++) n = (n << 8n) | BigInt(byte())
    return n
  }

  const item = (): Cbor => {
    const head = byte()
    const major = head >> 5
    const info = head & 31
    // Indefinite-length arrays/maps/bytes (info 31) are rare from wallets; handle arrays/maps.
    if (info === 31 && (major === 4 || major === 5)) {
      const items: Cbor[] = []
      while (buf[pos] !== 0xff) items.push(item())
      pos++
      if (major === 4) return items
      const m = new Map<Cbor, Cbor>()
      for (let i = 0; i < items.length; i += 2) m.set(items[i]!, items[i + 1]!)
      return m
    }
    switch (major) {
      case 0:
        return length(info)
      case 1:
        return -1n - length(info)
      case 2: {
        const n = Number(length(info))
        const out = buf.slice(pos, pos + n)
        pos += n
        return out
      }
      case 3: {
        const n = Number(length(info))
        const out = new TextDecoder().decode(buf.slice(pos, pos + n))
        pos += n
        return out
      }
      case 4: {
        const n = Number(length(info))
        return Array.from({ length: n }, () => item())
      }
      case 5: {
        const n = Number(length(info))
        const m = new Map<Cbor, Cbor>()
        for (let i = 0; i < n; i++) {
          const k = item()
          m.set(k, item())
        }
        return m
      }
      case 6:
        length(info) // tag number, e.g. 258 for sets — the tagged item is what matters
        return item()
      case 7:
        if (info === 20) return false
        if (info === 21) return true
        if (info === 22 || info === 23) return null
        throw new Error(`CBOR: unsupported simple value ${info}`)
      default:
        throw new Error(`CBOR: unknown major type ${major}`)
    }
  }

  return item()
}

/** One asset held in a Value. `unit` is policy id hex + asset name hex, MeshJS-style. */
export interface AssetAmount {
  unit: string
  policyId: string
  assetNameHex: string
  quantity: bigint
}

/** Decodes a Cardano `Value` (coin | [coin, multiasset]) as returned by CIP-30 `getBalance()`. */
export function decodeValue(hex: string): { lovelace: bigint; assets: AssetAmount[] } {
  const v = decodeCbor(hex)
  if (typeof v === 'bigint') return { lovelace: v, assets: [] }
  if (!Array.isArray(v) || typeof v[0] !== 'bigint') throw new Error('Not a Cardano Value')
  const assets: AssetAmount[] = []
  const multi = v[1]
  if (multi instanceof Map) {
    for (const [policy, names] of multi) {
      if (!(policy instanceof Uint8Array) || !(names instanceof Map)) continue
      const policyId = bytesToHex(policy)
      for (const [name, qty] of names) {
        if (!(name instanceof Uint8Array) || typeof qty !== 'bigint') continue
        const assetNameHex = bytesToHex(name)
        assets.push({ unit: policyId + assetNameHex, policyId, assetNameHex, quantity: qty })
      }
    }
  }
  return { lovelace: v[0], assets }
}
