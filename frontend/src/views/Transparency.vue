<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { blueprint, allowanceValidators } from '@/chain/blueprint'
import { libraryPieces, type LibraryPiece } from '@/chain/library'
import { network, blockfrostProjectId } from '@/config'

const ours = allowanceValidators()
const lib = ref<LibraryPiece[]>([])
const libState = ref<'loading' | 'ok' | 'error'>('loading')
const libMs = ref(0)
const libErr = ref('')

onMounted(async () => {
  const t0 = performance.now()
  try {
    lib.value = await libraryPieces()
    libState.value = 'ok'
  } catch (e) {
    libErr.value = e instanceof Error ? e.message : String(e)
    libState.value = 'error'
  }
  libMs.value = Math.round(performance.now() - t0)
})

const short = (title: string) => title.split('.').slice(0, 2).join('.')
</script>

<template>
  <div class="wrap page">
    <div class="page-head">
      <div>
        <p class="label"><i class="sq" style="background: var(--c-rule)" />Transparency</p>
        <h1 class="h-lg">What runs <span class="it">on-chain</span></h1>
      </div>
      <span class="label">{{ network.label }} · chain data via {{ blockfrostProjectId ? 'Blockfrost' : 'Koios (public)' }}</span>
    </div>

    <p class="lede intro">
      Each subscription is a smart wallet from contracts-library with two spending rules attached. Every charge runs both rules; if either says no, the transaction is invalid and never lands on the chain.
    </p>

    <section class="section">
      <div class="section-title">
        <h2 class="h-md">Allowance validators</h2>
        <span class="label" v-if="blueprint">blueprint · {{ blueprint.preamble.compiler?.name }} {{ blueprint.preamble.compiler?.version }} · Plutus {{ blueprint.preamble.plutusVersion }}</span>
      </div>
      <p v-if="!blueprint" class="note note--warn">No blueprint yet. Run <code>just build</code> at the repo root to compile the validators; this page picks it up automatically.</p>
      <table v-else class="table">
        <thead><tr><th>Script</th><th>Parameters (applied per subscription)</th><th>Unparameterised hash</th></tr></thead>
        <tbody>
          <tr v-for="v in ours" :key="v.hash">
            <td><span class="tagline"><i class="sq" style="background: var(--c-rule)" /><code>{{ short(v.title) }}</code></span></td>
            <td class="c-muted">{{ (v.parameters ?? []).map((p) => p.title).join(', ') || '—' }}</td>
            <td class="mono c-dim">{{ v.hash }}</td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="section">
      <div class="section-title">
        <h2 class="h-md">From contracts-library</h2>
        <span class="label">
          <template v-if="libState === 'loading'">loading in your browser…</template>
          <template v-else-if="libState === 'ok'">loaded in your browser in {{ libMs }} ms</template>
          <template v-else>failed to load</template>
        </span>
      </div>
      <p v-if="libState === 'error'" class="err">{{ libErr }}</p>
      <table v-if="lib.length" class="table">
        <thead><tr><th>Builder</th><th>Used for</th><th class="num">In this browser</th></tr></thead>
        <tbody>
          <tr v-for="s in lib" :key="s.name">
            <td><span class="tagline"><i class="sq" style="background: var(--c-merchant)" /><code>{{ s.name }}</code></span></td>
            <td class="c-muted">{{ s.role }}</td>
            <td class="num" :class="s.available ? 'ok' : 'err'">{{ s.available ? 'available' : 'missing' }}</td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="section">
      <div class="section-title"><h2 class="h-md">Deployed on {{ network.label }}</h2></div>
      <p class="note">Script addresses and policy ids appear here once the validators and the tUSD test token are deployed.</p>
    </section>
  </div>
</template>

<style scoped>
.intro { margin-bottom: 8px; }
code { color: var(--fg); }
</style>
