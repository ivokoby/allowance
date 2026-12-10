/**
 * How the browser reaches the chain: Blockfrost when frontend/.env has a
 * project id (VITE_BLOCKFROST_PROJECT_ID), else the public Koios API, which
 * needs no key. Both read UTxOs, evaluate scripts and submit.
 *
 * Koios' public endpoints answer without CORS headers, so the browser calls
 * it through the same origin: /koios/… is forwarded to Koios by the Vite
 * server in development (vite.config.ts) and by the host's rewrite rule once
 * deployed.
 */
import { blockfrostProjectId, network } from '@/config'
import { loadChainLibraries } from './library'

export const KOIOS_PROXY_PATH = '/koios'

export async function createChain() {
  const { mesh } = await loadChainLibraries()
  let provider
  if (blockfrostProjectId) {
    provider = new mesh.BlockfrostProvider(blockfrostProjectId)
  } else {
    // Constructed by network name (no auth header), then pointed at the proxy.
    const koios = new mesh.KoiosProvider(network.name === 'mainnet' ? 'api' : network.name)
    const http = (koios as unknown as { _axiosInstance: { defaults: { baseURL?: string } } })._axiosInstance
    http.defaults.baseURL = new URL(`${KOIOS_PROXY_PATH}/api/v1`, window.location.origin).href
    provider = koios
  }
  const builder = new mesh.TxBuilder({ network: network.name, provider })
  return { provider, builder, kind: blockfrostProjectId ? ('blockfrost' as const) : ('koios' as const) }
}

/** A POST to Koios through the proxy, for queries MeshJS' provider does not cover well. */
export async function koiosPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${KOIOS_PROXY_PATH}/api/v1/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`Koios ${path}: HTTP ${res.status}`)
  return (await res.json()) as T
}

export type Chain = Awaited<ReturnType<typeof createChain>>
