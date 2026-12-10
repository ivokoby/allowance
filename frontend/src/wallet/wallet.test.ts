import { describe, expect, it } from 'vitest'
import { decodeValue } from './cbor'
import { bech32Encode } from './bech32'
import { hexAddressToBech32 } from './cip30'

describe('decodeValue', () => {
  it('reads an ADA-only value', () => {
    // 1a 00989680 = uint 10_000_000
    expect(decodeValue('1a00989680')).toEqual({ lovelace: 10_000_000n, assets: [] })
  })

  it('reads a value with a native token', () => {
    const policy = 'ab'.repeat(28)
    const name = '74555344' // "tUSD"
    // [ 2_000_000, { policy: { name: 5_000_000 } } ]
    const hex = '82' + '1a001e8480' + 'a1' + '581c' + policy + 'a1' + '44' + name + '1a004c4b40'
    const v = decodeValue(hex)
    expect(v.lovelace).toBe(2_000_000n)
    expect(v.assets).toEqual([{ unit: policy + name, policyId: policy, assetNameHex: name, quantity: 5_000_000n }])
  })
})

describe('bech32', () => {
  it('matches the BIP-173 test vector', () => {
    // "a12uel5l" is the valid empty-data vector for hrp "a"
    expect(bech32Encode('a', new Uint8Array())).toBe('a12uel5l')
  })

  it('uses the testnet prefix for network id 0', () => {
    const header = '00' // base address, key/key, testnet
    expect(hexAddressToBech32(header + '11'.repeat(56)).startsWith('addr_test1')).toBe(true)
    expect(hexAddressToBech32('01' + '11'.repeat(56)).startsWith('addr1')).toBe(true)
  })
})
