/**
 * Notifications: small cards in a corner that say what just happened (a
 * transaction's progress, a charge that landed, a rule that refused) or ask
 * for a decision (an agent asking for a bigger budget). One reactive list,
 * shown by components/Toaster.vue.
 */
import { reactive } from 'vue'

export type NoticeKind = 'progress' | 'success' | 'error' | 'info' | 'charge' | 'refused' | 'ask'

export interface Notice {
  id: number
  kind: NoticeKind
  title: string
  body?: string
  /** A transaction to link to in the explorer. */
  txHash?: string
  /** A route to open ("Review"), or something to run. */
  action?: { label: string; to?: string; run?: () => void }
  /** Accent for the marker (a merchant's colour). */
  color?: string
  at: number
}

export const notices = reactive<Notice[]>([])

let nextId = 1
const timers = new Map<number, ReturnType<typeof setTimeout>>()

const LIFETIME: Record<NoticeKind, number> = {
  progress: 0, // stays until it is updated
  success: 6_000,
  info: 6_000,
  charge: 8_000,
  error: 10_000,
  refused: 10_000,
  ask: 0,
}

function schedule(id: number, kind: NoticeKind) {
  clearTimeout(timers.get(id))
  const ms = LIFETIME[kind]
  if (ms > 0) timers.set(id, setTimeout(() => dismiss(id), ms))
}

export function dismiss(id: number) {
  clearTimeout(timers.get(id))
  timers.delete(id)
  const i = notices.findIndex((n) => n.id === id)
  if (i >= 0) notices.splice(i, 1)
}

export interface NoticeHandle {
  id: number
  update(patch: Partial<Omit<Notice, 'id' | 'at'>>): void
  close(): void
}

export function notify(notice: Omit<Notice, 'id' | 'at'>): NoticeHandle {
  const id = nextId++
  notices.push({ ...notice, id, at: Date.now() })
  // Never more than four on screen: the oldest that is not waiting on anything goes.
  while (notices.length > 4) {
    const old = notices.find((n) => n.kind !== 'progress' && n.kind !== 'ask') ?? notices[0]!
    dismiss(old.id)
  }
  schedule(id, notice.kind)
  return {
    id,
    update(patch) {
      const n = notices.find((x) => x.id === id)
      if (!n) return
      Object.assign(n, patch)
      schedule(id, n.kind)
    },
    close: () => dismiss(id),
  }
}
