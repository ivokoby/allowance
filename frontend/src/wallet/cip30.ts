/**
 * CIP-30 wallet connection — the ONLY place the app talks to a browser wallet.
 *
 * It uses the raw `window.cardano` API (no MeshJS), so the rest of the app can
 * swap the transaction library without touching wallet code. Transaction
 * building lives in `src/chain/`; it only needs `signTx` / `submitTx` from here.
 * Spec: https://cips.cardano.org/cip/CIP-0030
 */
import { addressPrefix, bech32Encode } from './bech32'
import { decodeValue, hexToBytes, type AssetAmount } from './cbor'

/** The enabled API a CIP-30 wallet hands back after the user approves the dApp. */
export interface Cip30Api {
  getNetworkId(): Promise<number>
  getBalance(): Promise<string>
  getChangeAddress(): Promise<string>
  getUsedAddresses(): Promise<string[]>
  getRewardAddresses(): Promise<string[]>
  getUtxos(amount?: string): Promise<string[] | null>
  signTx(tx: string, partialSign?: boolean): Promise<string>
  signData(addr: string, payload: string): Promise<{ signature: string; key: string }>
  submitTx(tx: string): Promise<string>
}

interface Cip30Provider {
  name: string
  icon: string
  apiVersion: string
  enable(): Promise<Cip30Api>
  isEnabled(): Promise<boolean>
}

// MeshJS also types window.cardano, so read it through our own narrow type.
const injected = (): Record<string, Cip30Provider | undefined> | undefined =>
  typeof window !== 'undefined' ? (window as unknown as { cardano?: Record<string, Cip30Provider | undefined> }).cardano : undefined

export interface WalletInfo {
  id: string
  name: string
  icon: string
}

export interface WalletState {
  id: string
  name: string
  icon: string
  networkId: number
  address: string
  lovelace: bigint
  assets: AssetAmount[]
}

/** Lists browser wallets that implement CIP-30 (Lace, Eternl, Nami, Typhon, …). */
export function listWallets(): WalletInfo[] {
  const cardano = injected()
  if (!cardano) return []
  return Object.entries(cardano)
    .filter(([, p]) => p && typeof p.enable === 'function' && typeof p.name === 'string')
    .map(([id, p]) => ({ id, name: p!.name, icon: p!.icon }))
    // some wallets inject several aliases for the same name
    .filter((w, i, all) => all.findIndex((x) => x.name === w.name) === i)
}

function provider(id: string): Cip30Provider {
  const p = injected()?.[id]
  if (!p) throw new Error(`Wallet "${id}" is not installed`)
  return p
}

/** Asks the wallet for permission and returns its API. */
export async function enable(id: string): Promise<Cip30Api> {
  return provider(id).enable()
}

/** True when the user already approved this site, so we can reconnect silently. */
export async function isEnabled(id: string): Promise<boolean> {
  try {
    return await provider(id).isEnabled()
  } catch {
    return false
  }
}

export function hexAddressToBech32(hex: string): string {
  const bytes = hexToBytes(hex)
  return bech32Encode(addressPrefix(bytes), bytes)
}

/** Reads what the UI shows: network, main address and balances. */
export async function readState(id: string, api: Cip30Api): Promise<WalletState> {
  const p = provider(id)
  const [networkId, changeHex, balanceHex] = await Promise.all([
    api.getNetworkId(),
    api.getChangeAddress(),
    api.getBalance(),
  ])
  const { lovelace, assets } = decodeValue(balanceHex)
  return {
    id,
    name: p.name,
    icon: p.icon,
    networkId,
    address: hexAddressToBech32(changeHex),
    lovelace,
    assets,
  }
}
