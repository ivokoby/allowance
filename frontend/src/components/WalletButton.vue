<script setup lang="ts">
/** Connect / disconnect a CIP-30 wallet. All wallet logic lives in src/wallet/. */
import { onMounted, ref } from 'vue'
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui'
import { LogOut, Wallet, RefreshCw, Copy, Check } from 'lucide-vue-next'
import { useWallet } from '@/wallet/useWallet'
import { ada, shortHash } from '@/lib/format'
import { network } from '@/config'

const wallet = useWallet()
const open = ref(false)
const wallets = ref(wallet.available())
const copied = ref(false)

onMounted(() => {
  // Extensions inject window.cardano shortly after load; look again.
  setTimeout(() => (wallets.value = wallet.available()), 400)
  wallet.restore()
})

async function pick(id: string) {
  await wallet.connect(id)
  if (wallet.connected.value) open.value = false
}

async function copy(text: string) {
  await navigator.clipboard.writeText(text)
  copied.value = true
  setTimeout(() => (copied.value = false), 1200)
}
</script>

<template>
  <PopoverRoot v-model:open="open">
    <PopoverTrigger as-child>
      <button v-if="wallet.state.wallet" class="btn btn--line btn--sm">
        <img :src="wallet.state.wallet.icon" alt="" class="ico" />
        <span class="mono">{{ shortHash(wallet.state.wallet.address, 12, 4) }}</span>
      </button>
      <button v-else class="btn btn--solid btn--sm"><Wallet :stroke-width="1.5" /> Connect wallet</button>
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent class="ui-pop" side="bottom" align="end" :side-offset="8">
        <template v-if="wallet.state.wallet">
          <div class="ui-pop__title">{{ wallet.state.wallet.name }} · {{ network.label }}</div>
          <div class="bal">
            <span class="label">Balance</span>
            <span class="bal__num">{{ ada(wallet.state.wallet.lovelace) }} <small>tADA</small></span>
            <span v-if="wallet.state.wallet.assets.length" class="label">+ {{ wallet.state.wallet.assets.length }} other token{{ wallet.state.wallet.assets.length === 1 ? '' : 's' }}</span>
          </div>
          <button class="ui-pop__item" @click="copy(wallet.state.wallet.address)">
            <component :is="copied ? Check : Copy" :size="15" :stroke-width="1.5" /> {{ copied ? 'Copied' : 'Copy address' }}
          </button>
          <button class="ui-pop__item" @click="wallet.refresh()"><RefreshCw :size="15" :stroke-width="1.5" /> Refresh balance</button>
          <button class="ui-pop__item" @click="wallet.disconnect(); open = false"><LogOut :size="15" :stroke-width="1.5" /> Disconnect</button>
        </template>
        <template v-else>
          <div class="ui-pop__title">Choose a {{ network.label }} wallet</div>
          <button v-for="w in wallets" :key="w.id" class="ui-pop__item" :disabled="!!wallet.state.connecting" @click="pick(w.id)">
            <img :src="w.icon" alt="" />
            <span>{{ w.name }}</span>
            <span v-if="wallet.state.connecting === w.id" class="label" style="margin-left: auto">Waiting…</span>
          </button>
          <p v-if="!wallets.length" class="none">
            No Cardano wallet found in this browser. Install <a href="https://www.lace.io" target="_blank" rel="noopener">Lace</a> or
            <a href="https://eternl.io" target="_blank" rel="noopener">Eternl</a> and set it to {{ network.label }}.
          </p>
          <p v-if="wallet.state.error" class="err pad">{{ wallet.state.error }}</p>
        </template>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>

<style scoped>
.ico { width: 14px; height: 14px; }
.bal { display: grid; gap: 2px; padding: 4px 8px 12px; margin-bottom: 4px; border-bottom: 1px solid var(--line); }
.bal__num { font-size: 20px; letter-spacing: -0.02em; }
.bal__num small { font-size: 12px; color: var(--g2); }
.none { padding: 6px 8px 8px; color: var(--g1); font-size: 12px; line-height: 1.6; max-width: 260px; }
.none a { color: var(--fg); text-decoration: underline; text-underline-offset: 2px; }
.pad { padding: 4px 8px 6px; }
</style>
