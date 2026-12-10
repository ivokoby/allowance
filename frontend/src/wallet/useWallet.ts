/** App-wide wallet store (a plain reactive singleton — no Pinia needed). */
import { computed, reactive, readonly } from 'vue'
import { network } from '@/config'
import { enable, isEnabled, listWallets, readState, type Cip30Api, type WalletState } from './cip30'

const LAST = 'allowance:wallet'

const state = reactive({
  connecting: '' as string,
  error: '' as string,
  wallet: null as WalletState | null,
})
let api: Cip30Api | null = null

async function connect(id: string) {
  state.connecting = id
  state.error = ''
  try {
    api = await enable(id)
    const w = await readState(id, api)
    if (w.networkId !== network.networkId) {
      api = null
      throw new Error(`Switch ${w.name} to ${network.label} and try again.`)
    }
    state.wallet = w
    localStorage.setItem(LAST, id)
  } catch (e) {
    state.error = e instanceof Error ? e.message : 'The wallet refused the connection.'
  } finally {
    state.connecting = ''
  }
}

function disconnect() {
  api = null
  state.wallet = null
  localStorage.removeItem(LAST)
}

async function refresh() {
  if (api && state.wallet) state.wallet = await readState(state.wallet.id, api)
}

/** Reconnects without a popup if the user approved this site before. */
async function restore() {
  const id = localStorage.getItem(LAST)
  if (id && (await isEnabled(id))) await connect(id)
}

export function useWallet() {
  return {
    state: readonly(state),
    connected: computed(() => state.wallet !== null),
    available: listWallets,
    connect,
    disconnect,
    refresh,
    restore,
    /** The enabled CIP-30 API, for signing. Throws if no wallet is connected. */
    api(): Cip30Api {
      if (!api) throw new Error('Connect a wallet first')
      return api
    },
  }
}
