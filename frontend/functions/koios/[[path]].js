// Cloudflare Pages Function: forwards /koios/* to Koios' public API, which
// sends no CORS headers and so cannot be called from the browser directly
// (see src/chain/provider.ts). The dev server does the same with Vite's proxy.
// Must match CARDANO_NETWORK in the repo-root .env.
const KOIOS_URL = 'https://preprod.koios.rest'

export async function onRequest({ request }) {
  const url = new URL(request.url)
  const target = new URL(url.pathname.slice('/koios'.length) + url.search, KOIOS_URL)
  const headers = new Headers(request.headers)
  headers.delete('cookie')
  return fetch(target, {
    method: request.method,
    headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
  })
}
