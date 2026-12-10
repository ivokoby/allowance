import { deployment } from '@/chain/deployment'
import { createChainService } from './chain'
import { createDemoService } from './demo'
import type { AllowanceService } from './types'

/**
 * The service the screens use: real transactions when this network has a
 * deployment (../deployments/<network>.json, written by `just deploy`), else
 * the in-browser demo. VITE_ALLOWANCE_MODE=demo in frontend/.env forces the demo.
 */
const forceDemo = import.meta.env.VITE_ALLOWANCE_MODE?.trim() === 'demo'

export const allowance: AllowanceService = deployment && !forceDemo ? createChainService(deployment) : createDemoService()

export * from './types'
