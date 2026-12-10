/**
 * Lazy loader for the transaction library (~6 MB with WASM). It is only
 * fetched when a screen actually needs the chain, so the first paint is light.
 */
let cache: Promise<{ mesh: typeof import('@meshsdk/core') }> | null = null

export function loadChainLibraries() {
  cache ??= import('@meshsdk/core').then((mesh) => ({ mesh }))
  return cache
}
