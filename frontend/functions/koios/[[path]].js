// Cloudflare Pages Function: /koios/* on the app's own origin.
//
// Koios' public API sends no CORS headers, so the browser cannot call it
// directly (see src/chain/provider.ts). This forwards the call and, for reads,
// stands between the app and a single public indexer:
//
//  - an answer younger than a few seconds is served again without asking
//    Koios, so many visitors cost one upstream request;
//  - when Koios fails, is slow or rate-limits, the last good answer to the
//    same question is served instead, marked `x-allowance-cache: stale` (the
//    app shows "cached" in its header and keeps working, read-only).
//
// Submitting a transaction and evaluating one are never cached or replayed.
// The dev server forwards the same path with Vite's proxy, without the cache.
// Must match CARDANO_NETWORK in the repo-root .env.
const KOIOS_URL = 'https://preprod.koios.rest'

/** An answer this young is served as is (ms). */
const FRESH_MS = 4_000
/** How long a good answer is kept to fall back on (s). */
const KEEP_S = 86_400
/** After this long Koios is treated as failed (ms). */
const TIMEOUT_MS = 9_000
/** Never cached: they change the chain or depend on its state right now. */
const PASS_THROUGH = /\/(submittx|ogmios)(\/|\?|$)/

async function cacheKey(target, body) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  const key = new URL(target)
  key.searchParams.set('__body', hex)
  return new Request(key.href, { method: 'GET' })
}

function reply(stored, state) {
  const headers = new Headers(stored.headers)
  headers.set('cache-control', 'no-store')
  headers.set('x-allowance-cache', state)
  return new Response(stored.body, { status: stored.status, headers })
}

export async function onRequest({ request, waitUntil }) {
  const url = new URL(request.url)
  const target = new URL(url.pathname.slice('/koios'.length) + url.search, KOIOS_URL)
  const headers = new Headers(request.headers)
  headers.delete('cookie')
  headers.delete('host')

  const isRead = request.method === 'GET' || request.method === 'POST'
  if (!isRead || PASS_THROUGH.test(target.pathname)) {
    return fetch(target, {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
    })
  }

  const body = request.method === 'POST' ? await request.text() : ''
  let cache
  let key
  let stored
  try {
    cache = caches.default
    key = await cacheKey(target, body)
    stored = await cache.match(key)
  } catch {
    cache = undefined
  }
  if (stored) {
    const age = Date.now() - Number(stored.headers.get('x-allowance-stored') ?? 0)
    if (age < FRESH_MS) return reply(stored, 'hit')
  }

  let upstream
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body: request.method === 'POST' ? body : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    upstream = undefined
  }

  // A 4xx other than a rate limit is Koios' real answer to this question.
  const failed = !upstream || upstream.status >= 500 || upstream.status === 429
  if (failed) {
    if (stored) return reply(stored, 'stale')
    return upstream ?? new Response('{"error":"The indexer did not answer"}', { status: 504, headers: { 'content-type': 'application/json' } })
  }
  if (!upstream.ok || !cache) return upstream

  const text = await upstream.text()
  const kept = new Headers({
    'content-type': upstream.headers.get('content-type') ?? 'application/json',
    'cache-control': `public, max-age=${KEEP_S}`,
    'x-allowance-stored': String(Date.now()),
  })
  const save = cache.put(key, new Response(text, { status: 200, headers: kept })).catch(() => {})
  if (waitUntil) waitUntil(save)
  return reply(new Response(text, { status: 200, headers: kept }), 'miss')
}
