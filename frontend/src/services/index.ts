/**
 * The service the screens use, and the switch between its two forms:
 *
 *  - live: the chain. Real data and real transactions, when this network has
 *    a deployment (../deployments/<network>.json, written by `just deploy`).
 *    Without a wallet the visitor sees the deployment's example account.
 *  - sandbox: the same screens on simulated data, where every action works
 *    without a wallet.
 *
 * VITE_ALLOWANCE_MODE=demo in frontend/.env starts in the sandbox.
 */
import { ref } from 'vue'
import { deployment } from '@/chain/deployment'
import { createChainService } from './chain'
import { createSandboxService } from './sandbox'
import type { AllowanceService } from './types'

const MODE_KEY = 'allowance:mode'
const forceSandbox = import.meta.env.VITE_ALLOWANCE_MODE?.trim() === 'demo'

const live = deployment && !forceSandbox ? createChainService(deployment) : null
const sandbox = createSandboxService()

/** Whether a live deployment exists to switch to. */
export const hasLive = live !== null

const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(MODE_KEY) : null
export const mode = ref<'live' | 'sandbox'>(live && saved !== 'sandbox' ? 'live' : 'sandbox')

export function setMode(next: 'live' | 'sandbox') {
  mode.value = next === 'live' && live ? 'live' : 'sandbox'
  localStorage.setItem(MODE_KEY, mode.value)
}

export const resetSandbox = () => sandbox.reset()

const current = (): AllowanceService => (mode.value === 'live' && live ? live : sandbox)

/** Follows `mode`: anything computed from it updates when the mode changes. */
export const allowance: AllowanceService = new Proxy({} as AllowanceService, {
  get(_target, key) {
    const service = current() as unknown as Record<string | symbol, unknown>
    const value = service[key]
    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(service) : value
  },
})

export * from './types'
export { requests, ask, settle, requestLink, parseRequest } from './requests'
