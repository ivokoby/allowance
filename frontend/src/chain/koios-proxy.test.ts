import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error a plain JS module served by Cloudflare Pages
import { onRequest } from '../../functions/koios/[[path]].js'

/** The part of Cloudflare's Cache API the function uses. */
function fakeCache() {
  const entries = new Map<string, Response>()
  return {
    entries,
    match: async (key: Request) => entries.get(key.url)?.clone(),
    put: async (key: Request, value: Response) => void entries.set(key.url, value),
  }
}

const post = (path: string, body: unknown) =>
  new Request(`https://app.example/koios/api/v1/${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })

describe('the Koios proxy', () => {
  let cache: ReturnType<typeof fakeCache>
  const upstream = vi.fn<(input: URL | Request | string, init?: RequestInit) => Promise<Response>>()

  beforeEach(() => {
    cache = fakeCache()
    vi.stubGlobal('caches', { default: cache })
    vi.stubGlobal('fetch', upstream)
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    upstream.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('forwards a read to Koios and marks it as new', async () => {
    upstream.mockResolvedValueOnce(answer([{ a: 1 }]))
    const res = await onRequest({ request: post('address_utxos', { _addresses: ['x'] }) })
    expect(String(upstream.mock.calls[0]![0])).toBe('https://preprod.koios.rest/api/v1/address_utxos')
    expect(res.headers.get('x-allowance-cache')).toBe('miss')
    expect(await res.json()).toEqual([{ a: 1 }])
  })

  it('answers the same question from memory for a few seconds', async () => {
    upstream.mockResolvedValueOnce(answer([1]))
    await onRequest({ request: post('address_utxos', { _addresses: ['x'] }) })
    vi.setSystemTime(1_002_000)
    const res = await onRequest({ request: post('address_utxos', { _addresses: ['x'] }) })
    expect(upstream).toHaveBeenCalledTimes(1)
    expect(res.headers.get('x-allowance-cache')).toBe('hit')
    expect(await res.json()).toEqual([1])
  })

  it('keeps different questions apart', async () => {
    upstream.mockResolvedValueOnce(answer([1])).mockResolvedValueOnce(answer([2]))
    await onRequest({ request: post('address_utxos', { _addresses: ['x'] }) })
    const res = await onRequest({ request: post('address_utxos', { _addresses: ['y'] }) })
    expect(await res.json()).toEqual([2])
  })

  it('serves the last good answer when Koios fails', async () => {
    upstream.mockResolvedValueOnce(answer([1]))
    await onRequest({ request: post('address_utxos', { _addresses: ['x'] }) })
    vi.setSystemTime(1_060_000)
    for (const failure of [() => Promise.reject(new Error('down')), () => Promise.resolve(answer({ error: 'busy' }, 503)), () => Promise.resolve(answer({}, 429))]) {
      upstream.mockImplementationOnce(failure)
      const res = await onRequest({ request: post('address_utxos', { _addresses: ['x'] }) })
      expect(res.status).toBe(200)
      expect(res.headers.get('x-allowance-cache')).toBe('stale')
      expect(await res.json()).toEqual([1])
    }
  })

  it('says so when Koios fails and nothing was kept', async () => {
    upstream.mockRejectedValueOnce(new Error('down'))
    const res = await onRequest({ request: post('address_utxos', { _addresses: ['x'] }) })
    expect(res.status).toBe(504)
  })

  it('never keeps or replays a submission', async () => {
    upstream.mockResolvedValue(answer('txhash'))
    const submit = () => new Request('https://app.example/koios/api/v1/submittx', { method: 'POST', body: 'cbor' })
    await onRequest({ request: submit() })
    await onRequest({ request: submit() })
    expect(upstream).toHaveBeenCalledTimes(2)
    expect(cache.entries.size).toBe(0)
  })
})
