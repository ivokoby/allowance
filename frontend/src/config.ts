/** Runtime configuration. Network comes from the repo-root .env (CARDANO_NETWORK). */
const NETWORKS = {
  mainnet: { networkId: 1, label: 'Mainnet', explorer: 'https://cardanoscan.io', koios: 'https://api.koios.rest/api/v1' },
  preprod: { networkId: 0, label: 'Preprod', explorer: 'https://preprod.cardanoscan.io', koios: 'https://preprod.koios.rest/api/v1' },
  preview: { networkId: 0, label: 'Preview', explorer: 'https://preview.cardanoscan.io', koios: 'https://preview.koios.rest/api/v1' },
} as const

export type NetworkName = keyof typeof NETWORKS

const name = (__CARDANO_NETWORK__ in NETWORKS ? __CARDANO_NETWORK__ : 'preprod') as NetworkName

export const network = { name, ...NETWORKS[name] }

/** Blockfrost project id from frontend/.env. Blank means "use Koios". */
export const blockfrostProjectId = import.meta.env.VITE_BLOCKFROST_PROJECT_ID?.trim() || ''

export const explorerAddress = (addr: string) => `${network.explorer}/address/${addr}`
export const explorerTx = (hash: string) => `${network.explorer}/transaction/${hash}`
export const explorerPolicy = (id: string) => `${network.explorer}/tokenPolicy/${id}`

/** Where the source lives: the footer and the security page link to it. */
export const repo = 'https://github.com/ivokoby/allowance'
export const repoFile = (path: string) => `${repo}/blob/main/${path}`
