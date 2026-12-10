// Cloudflare Worker that serves the built app (dist/) and forwards /koios/* to
// Koios' public API, which sends no CORS headers and so cannot be called from
// the browser directly (see src/chain/provider.ts). The dev server does the
// same with Vite's proxy.
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/koios/')) {
      const target = new URL(url.pathname.slice('/koios'.length) + url.search, env.KOIOS_URL)
      const headers = new Headers(request.headers)
      headers.delete('cookie')
      return fetch(target, {
        method: request.method,
        headers,
        body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      })
    }
    return env.ASSETS.fetch(request)
  },
}
