import { createDemoService } from './demo'

/**
 * The service the screens use. Today it is the in-browser demo; when the
 * off-chain builders land, swap this line for the on-chain implementation.
 */
export const allowance = createDemoService()

export * from './types'
