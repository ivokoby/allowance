/**
 * The public setup of Allowance on this network: ../deployments/<network>.json,
 * written by `just deploy` (token, merchant, plans). When the file is missing
 * the app runs on demo data instead.
 */
import type { Deployment } from 'allowance-off-chain'
import { network } from '@/config'

// A glob with no match resolves to {}, so the app still builds without the files.
const found = import.meta.glob<Deployment>('../../../deployments/*.json', { eager: true, import: 'default' })

export const deployment: Deployment | null =
  Object.entries(found).find(([path]) => path.endsWith(`/${network.name}.json`))?.[1] ?? null
