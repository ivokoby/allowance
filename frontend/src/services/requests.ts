/**
 * Permission requests: someone (an AI agent, an API provider) asks the owner
 * of a wallet for an allowance, and the owner approves or denies it. Nothing
 * moves until the owner signs: a request is only a proposal.
 *
 * A request travels as a link (…/wallet?request=<data>): whoever wants a
 * budget sends the owner that link, and the owner sees a card with exactly
 * what would be allowed. No server is involved.
 */
import { reactive } from 'vue'
import { notify } from '@/lib/notify'
import { formatInterval, formatUnits } from '@/lib/format'
import type { PermissionRequest } from './types'

export const requests = reactive<PermissionRequest[]>([])

type Wire = Omit<PermissionRequest, 'id' | 'maxSpend'> & { maxSpend: string }

const b64 = {
  encode: (text: string) => btoa(unescape(encodeURIComponent(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  decode: (data: string) => decodeURIComponent(escape(atob(data.replace(/-/g, '+').replace(/_/g, '/')))),
}

/** The link that carries a request to the owner. */
export function requestLink(request: Omit<PermissionRequest, 'id'>): string {
  const wire: Wire = { ...request, maxSpend: request.maxSpend.toString() }
  return `${window.location.origin}/wallet?request=${b64.encode(JSON.stringify(wire))}`
}

/** Read a request from a link's `request` parameter. Null when it is not one. */
export function parseRequest(data: string): Omit<PermissionRequest, 'id'> | null {
  try {
    const w = JSON.parse(b64.decode(data)) as Wire
    const ok =
      typeof w.label === 'string' &&
      /^[\x20-\x7e]{1,32}$/.test(w.label) &&
      /^[0-9a-f]{56}$/.test(w.spenderKey) &&
      /^addr(_test)?1[0-9a-z]+$/.test(w.recipient) &&
      /^\d+$/.test(w.maxSpend) &&
      Number.isSafeInteger(w.interval) &&
      w.interval >= 60_000
    if (!ok) return null
    return {
      from: String(w.from ?? 'Someone').slice(0, 40),
      label: w.label,
      title: String(w.title ?? w.label).slice(0, 60),
      spenderKey: w.spenderKey,
      recipient: w.recipient,
      maxSpend: BigInt(w.maxSpend),
      interval: w.interval,
      reason: String(w.reason ?? '').slice(0, 160),
      replaces: typeof w.replaces === 'string' ? w.replaces : undefined,
    }
  } catch {
    return null
  }
}

let next = 1

/** Put a request in front of the owner: a card in the wallet and a notification. */
export function ask(request: Omit<PermissionRequest, 'id'>, symbol = 'tUSD'): PermissionRequest {
  const same = requests.find((r) => r.label === request.label && r.maxSpend === request.maxSpend && r.interval === request.interval)
  if (same) return same
  const added: PermissionRequest = { ...request, id: `rq-${next++}` }
  requests.push(added)
  notify({
    kind: 'ask',
    title: `${request.from} asks for a budget`,
    body: `${formatUnits(request.maxSpend)} ${symbol} / ${formatInterval(request.interval)}. Nothing changes until you approve.`,
    action: { label: 'Review', to: '/wallet#requests' },
  })
  return added
}

export function settle(id: string) {
  const i = requests.findIndex((r) => r.id === id)
  if (i >= 0) requests.splice(i, 1)
}
