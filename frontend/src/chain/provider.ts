/**
 * How the browser reaches the chain, built so that no single indexer can blank
 * the app:
 *
 *  - Koios, which needs no key, is called on the app's own origin (/koios/…).
 *    Koios answers without CORS headers, so the Vite server forwards that path
 *    in development (vite.config.ts) and a small function does once hosted
 *    (functions/koios). The hosted function also keeps recent answers for a few
 *    seconds and serves the last good one when Koios fails.
 *  - Blockfrost, when frontend/.env has a project id, is the second source:
 *    every read that fails on Koios is retried there.
 *  - What was read last is kept by the services (see services/chain.ts), so a
 *    failed read leaves the screens as they were, marked as not live.
 *
 * `health` says which of these is true right now; the header shows it.
 */
import { reactive } from 'vue'
import { blockfrostProjectId, network } from '@/config'
import { loadChainLibraries } from './library'

export const KOIOS_PROXY_PATH = '/koios'

export const health = reactive({
  /** Where the last read came from. */
  source: 'Koios',
  /** The last read worked. */
  ok: true,
  /** The last answer was a kept copy served because the indexer failed. */
  stale: false,
  /** When a read last worked (ms). */
  lastOk: 0,
  error: '',
})

function noteOk(source: string) {
  health.source = source
  health.ok = true
  health.error = ''
  health.lastOk = Date.now()
}

function noteError(error: unknown) {
  health.ok = false
  health.error = error instanceof Error ? error.message : String(error)
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type AnyProvider = Record<string, unknown>

/**
 * One provider out of several: reads (`fetch…`, `get…`) go to the first, are
 * tried again once, then go to the next. Evaluation and submission stay on the
 * first: a script that says no must not be asked again somewhere else.
 */
function failover<T extends object>(sources: { name: string; provider: T }[]): T {
  const first = sources[0]!.provider as unknown as AnyProvider
  return new Proxy(first, {
    get(target, key) {
      const value = target[key as string]
      if (typeof value !== 'function') return value
      const name = String(key)
      // A bare `get` is a caller probing one API's own paths: it is not a read to retry elsewhere.
      if (!/^(fetch|get)./.test(name)) return value.bind(target)
      return async (...args: unknown[]) => {
        let last: unknown
        for (const [i, source] of sources.entries()) {
          const provider = source.provider as unknown as AnyProvider
          const call = provider[name] as ((...a: unknown[]) => Promise<unknown>) | undefined
          if (typeof call !== 'function') continue
          for (let attempt = 0; attempt < (i === 0 ? 2 : 1); attempt++) {
            try {
              const result = await call.apply(provider, args)
              noteOk(source.name)
              return result
            } catch (error) {
              last = error
              if (attempt === 0 && i === 0) await wait(700)
            }
          }
        }
        noteError(last)
        throw last
      }
    },
  }) as unknown as T
}

export async function createChain() {
  const { mesh } = await loadChainLibraries()
  // Constructed by network name (no auth header), then pointed at the proxy.
  const koios = new mesh.KoiosProvider(network.name === 'mainnet' ? 'api' : network.name)
  const http = (
    koios as unknown as {
      _axiosInstance: {
        defaults: { baseURL?: string }
        interceptors: { response: { use(ok: (r: { headers?: Record<string, string> }) => unknown): void } }
      }
    }
  )._axiosInstance
  http.defaults.baseURL = new URL(`${KOIOS_PROXY_PATH}/api/v1`, window.location.origin).href
  http.interceptors.response.use((response) => {
    health.stale = response.headers?.['x-allowance-cache'] === 'stale'
    return response
  })
  const sources: { name: string; provider: InstanceType<typeof mesh.KoiosProvider> }[] = [{ name: 'Koios', provider: koios }]
  if (blockfrostProjectId) {
    sources.push({
      name: 'Blockfrost',
      provider: new mesh.BlockfrostProvider(blockfrostProjectId) as unknown as InstanceType<typeof mesh.KoiosProvider>,
    })
  }
  const provider = failover(sources)
  const builder = new mesh.TxBuilder({ network: network.name, provider })
  return { provider, builder }
}

/** A POST to Koios through the proxy, for queries MeshJS' provider does not cover. */
export async function koiosPost<T>(path: string, body: unknown): Promise<T> {
  let last: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${KOIOS_PROXY_PATH}/api/v1/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new Error(`Koios ${path.split('?')[0]}: HTTP ${res.status}`)
      health.stale = res.headers.get('x-allowance-cache') === 'stale'
      noteOk('Koios')
      return (await res.json()) as T
    } catch (error) {
      last = error
      if (attempt === 0) await wait(700)
    }
  }
  noteError(last)
  throw last
}

export type Chain = Awaited<ReturnType<typeof createChain>>
