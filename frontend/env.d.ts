/// <reference types="vite/client" />

declare const __CARDANO_NETWORK__: string

interface ImportMetaEnv {
  readonly VITE_BLOCKFROST_PROJECT_ID?: string
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}
