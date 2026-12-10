import { fileURLToPath, URL } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import wasm from 'vite-plugin-wasm'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

// The repo-root .env is the shared connection seam (see AGENTS.md). We only read
// CARDANO_NETWORK from it; personal keys live in frontend/.env (git-ignored).
export default defineConfig(({ mode }) => {
  const root = loadEnv(mode, fileURLToPath(new URL('..', import.meta.url)), '')
  const network = root.CARDANO_NETWORK || 'preprod'

  return {
    plugins: [
      vue(),
      wasm(),
      // MeshJS and @contracts-library/meshjs expect a few Node built-ins.
      nodePolyfills({
        include: ['crypto', 'stream', 'buffer', 'util', 'events', 'process', 'vm'],
        globals: { Buffer: true, process: true, global: true },
      }),
    ],
    define: {
      __CARDANO_NETWORK__: JSON.stringify(network),
    },
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    server: {
      // Allow reading ../blueprint/plutus.json (produced by the on-chain build).
      fs: { allow: ['..'] },
    },
    build: {
      target: 'esnext',
      chunkSizeWarningLimit: 8000,
    },
    test: {
      environment: 'node',
    },
  }
})
