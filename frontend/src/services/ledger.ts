/**
 * The history of every account, read from the chain.
 *
 * All accounts live at one script address, so its transaction list is the
 * whole history: each transaction spends one account UTxO and writes it back
 * (or opens one, or closes one). Comparing the two says what happened, and a
 * charge also carries its own receipt (account, row, period) in the datum of
 * the output that pays the merchant. Nothing here is trusted from a server:
 * the datums are decoded with the SDK, the same way the collector reads them.
 *
 * Transactions never change once they are on chain, so what was worked out is
 * kept in localStorage by hash and only new ones are fetched.
 */
import type { UTxO } from '@meshsdk/core'
import type { AccountView } from 'allowance-off-chain'
import { koiosPost } from '@/chain/provider'
import { network } from '@/config'
import type { LedgerEvent } from './types'

type Sdk = typeof import('allowance-off-chain')
type Protocol = ReturnType<Sdk['protocolOf']>

interface KoiosIo {
  payment_addr?: { bech32?: string }
  tx_hash: string
  tx_index: number
  value: string
  inline_datum?: { bytes?: string } | null
  asset_list?: { policy_id: string; asset_name: string | null; quantity: string }[] | null
}

interface KoiosTx {
  tx_hash: string
  tx_timestamp: number
  inputs: KoiosIo[]
  outputs: KoiosIo[]
}

/** How many of the newest transactions are read. */
const WINDOW = 120
const CHUNK = 25

type Stored = Omit<LedgerEvent, 'amount'> & { amount?: string }

const storageKey = (protocol: Protocol) => `allowance:ledger:${network.name}:${protocol.accountAddress.slice(-12)}:v2`

function loadStore(key: string): Record<string, Stored[]> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, Stored[]>
  } catch {
    return {}
  }
}

const toUtxo = (io: KoiosIo): UTxO => ({
  input: { txHash: io.tx_hash, outputIndex: io.tx_index },
  output: {
    address: io.payment_addr?.bech32 ?? '',
    amount: [
      { unit: 'lovelace', quantity: io.value },
      ...(io.asset_list ?? []).map((a) => ({ unit: a.policy_id + (a.asset_name ?? ''), quantity: a.quantity })),
    ],
    plutusData: io.inline_datum?.bytes ?? undefined,
  },
})

const idOf = (view: AccountView) => `${view.ref.seed.txHash}#${view.ref.seed.outputIndex}`
const rowKey = (row: { label: string; anchor: number }) => `${row.label}@${row.anchor}`

/** What one transaction did to the account it touched. */
export function digest(lib: Sdk, protocol: Protocol, unit: string, tx: KoiosTx): LedgerEvent[] {
  const read = (ios: KoiosIo[]) => ios.map(toUtxo).flatMap((u) => lib.readAccount(protocol, u) ?? [])
  const before = read(tx.inputs)[0]
  const after = read(tx.outputs)[0]
  const subject = after ?? before
  if (!subject) return []
  const accountId = idOf(subject)
  const at = tx.tx_timestamp * 1000
  const events: LedgerEvent[] = []
  const add = (e: Omit<LedgerEvent, 'id' | 'txHash' | 'at' | 'accountId'>) =>
    events.push({ ...e, id: `${tx.tx_hash}:${events.length}`, txHash: tx.tx_hash, at, accountId })
  const held = (view?: AccountView) => view?.balances[unit] ?? 0n

  if (!before && after) {
    add({ kind: 'open', amount: held(after) })
    for (const row of after.allowances) add({ kind: 'grant', label: row.label })
    return events
  }
  if (before && !after) {
    add({ kind: 'close', amount: held(before) })
    return events
  }
  if (!before || !after) return events

  // A charge pays an output that carries the receipt of the period it paid for.
  for (const out of tx.outputs) {
    const bytes = out.inline_datum?.bytes
    if (!bytes || out.payment_addr?.bech32 === protocol.accountAddress) continue
    const receipt = lib.decodeReceipt(bytes)
    if (!receipt || `${receipt.account.txHash}#${receipt.account.outputIndex}` !== accountId) continue
    const paid = (out.asset_list ?? []).find((a) => a.policy_id + (a.asset_name ?? '') === unit)
    add({
      kind: 'charge',
      amount: paid ? BigInt(paid.quantity) : held(before) - held(after),
      label: receipt.label,
      period: receipt.period,
      recipient: out.payment_addr?.bech32,
    })
  }
  if (events.length) return events

  const was = new Set(before.allowances.map(rowKey))
  const is = new Set(after.allowances.map(rowKey))
  for (const row of after.allowances) if (!was.has(rowKey(row))) add({ kind: 'grant', label: row.label })
  for (const row of before.allowances) if (!is.has(rowKey(row))) add({ kind: 'revoke', label: row.label })
  const delta = held(after) - held(before)
  if (delta > 0n) add({ kind: 'deposit', amount: delta })
  if (delta < 0n) add({ kind: 'withdraw', amount: -delta })
  return events
}

/**
 * The newest events of every account, newest first. Reads only what is not
 * kept yet. `pinned` are transactions to keep in the history however old they
 * get (the deployment's example ones): a plan charged every few minutes would
 * otherwise push an account's opening and its other allowances out of the
 * window within hours.
 */
export async function readLedger(lib: Sdk, protocol: Protocol, unit: string, pinned: string[] = []): Promise<LedgerEvent[]> {
  const key = storageKey(protocol)
  const store = loadStore(key)
  const txs = await koiosPost<{ tx_hash: string; block_height: number }[]>(`address_txs?order=block_height.desc&limit=${WINDOW}`, {
    _addresses: [protocol.accountAddress],
  })
  const hashes = [...new Set([...txs.map((t) => t.tx_hash), ...pinned])]
  const unknown = hashes.filter((h) => store[h] === undefined)
  for (let i = 0; i < unknown.length; i += CHUNK) {
    const infos = await koiosPost<KoiosTx[]>('tx_info', {
      _tx_hashes: unknown.slice(i, i + CHUNK),
      _inputs: true,
      _metadata: false,
      _assets: true,
      _withdrawals: false,
      _certs: false,
      _scripts: true,
      // Koios leaves the datum bytes out without this.
      _bytecode: true,
    })
    for (const info of infos) {
      store[info.tx_hash] = digest(lib, protocol, unit, info).map((e) => ({ ...e, amount: e.amount?.toString() }))
    }
  }
  // Keep only what is still in the window, so the store cannot grow forever.
  const kept: Record<string, Stored[]> = {}
  for (const h of hashes) if (store[h]) kept[h] = store[h]!
  try {
    localStorage.setItem(key, JSON.stringify(kept))
  } catch {
    // storage full or unavailable: read again next time
  }
  return hashes
    .flatMap((h) => kept[h] ?? [])
    .map((e) => ({ ...e, amount: e.amount === undefined ? undefined : BigInt(e.amount) }))
    .sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1))
}
