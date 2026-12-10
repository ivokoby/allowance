<script setup lang="ts">
/**
 * "My wallet": one balance and every permission given over it. Without a
 * connected wallet it shows the deployment's example account, read from the
 * chain; in the sandbox every action works on simulated data.
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { ArrowDownToLine, ArrowUpFromLine, ArrowUpRight, Bot, Plus, Power, X } from 'lucide-vue-next'
import { allowance, ask, mode, parseRequest, requests, setMode, settle, hasLive, type PermissionRequest, type Row } from '@/services'
import { useWallet } from '@/wallet/useWallet'
import { useNow } from '@/lib/useNow'
import { ada, formatInterval, formatUnits, parseUnits, shortHash } from '@/lib/format'
import { explorerAddress, network } from '@/config'
import { deployment } from '@/chain/deployment'
import { notify } from '@/lib/notify'
import AllowanceCard from '@/components/AllowanceCard.vue'
import ActivityList from '@/components/ActivityList.vue'
import PixelWaves from '@/components/PixelWaves.vue'
import WalletButton from '@/components/WalletButton.vue'

const DAY = 86_400_000
const route = useRoute()
const router = useRouter()
const wallet = useWallet()
const now = useNow(1000)

const account = computed(() => allowance.account())
const canSign = computed(() => allowance.canSign())
const symbol = computed(() => allowance.token.symbol)
const loading = computed(() => mode.value === 'live' && !allowance.sync.ready)
const events = computed(() => {
  const id = account.value?.id
  return id ? allowance.events().filter((e) => e.accountId === id) : []
})

/** The most every allowance together can take per day, and how long the balance covers it. */
const outflow = computed(() => {
  const rows = account.value?.rows ?? []
  const perDay = rows.reduce((sum, r) => sum + (Number(r.maxSpend) * DAY) / r.interval, 0)
  const days = perDay > 0 ? Number(account.value?.balance ?? 0n) / perDay : Infinity
  const shares = rows.map((r) => ({ row: r, share: perDay > 0 ? ((Number(r.maxSpend) * DAY) / r.interval / perDay) * 100 : 0 }))
  return { perDay, days, shares }
})
const covers = computed(() => {
  const d = outflow.value.days
  if (!Number.isFinite(d)) return 'No one can take anything'
  if (d >= 60) return `Covers every allowance for about ${Math.round(d / 30)} months`
  if (d >= 2) return `Covers every allowance for about ${Math.round(d)} days`
  if (d * 24 >= 1) return `Covers every allowance for about ${Math.round(d * 24)} hours`
  return 'Covers less than an hour at full use'
})

// What the visitor sees when they try to act on a wallet they cannot sign for.
const gate = ref(false)
function guard(): boolean {
  if (canSign.value) return true
  gate.value = true
  return false
}

// One panel open at a time: add funds, withdraw, close, new agent budget.
const panel = ref<'' | 'add' | 'withdraw' | 'close' | 'agent'>('')
const amount = ref('')
const busy = ref(false)
const error = ref('')
function open(p: typeof panel.value) {
  if (!guard()) return
  panel.value = panel.value === p ? '' : p
  amount.value = ''
  error.value = ''
}

async function run(action: () => Promise<unknown>) {
  busy.value = true
  error.value = ''
  try {
    await action()
    panel.value = ''
  } catch (e) {
    error.value = e instanceof Error ? e.message.split('. ')[0]! : 'It could not be done'
  } finally {
    busy.value = false
  }
}

const walletTokens = computed(() => wallet.state.wallet?.assets.find((a) => a.unit === allowance.token.unit)?.quantity ?? 0n)

function submitAmount() {
  const units = parseUnits(amount.value)
  if (units === null) {
    error.value = 'Enter an amount, like 25 or 2.5'
    return
  }
  void run(() => (panel.value === 'add' ? allowance.addFunds(units) : allowance.withdraw(units)))
}

const confirming = ref('')
async function revoke(row: Row) {
  if (!guard()) return
  if (confirming.value !== row.id) {
    confirming.value = row.id
    return
  }
  confirming.value = ''
  await run(() => allowance.revoke(row.id))
}

// A budget for an agent, given by hand.
const agent = reactive({ label: 'my-agent', key: '', provider: '', amount: '50', interval: 7 * DAY })
const PERIODS = [
  { label: '1 day', ms: DAY },
  { label: '7 days', ms: 7 * DAY },
  { label: '30 days', ms: 30 * DAY },
]
function giveBudget() {
  const units = parseUnits(agent.amount)
  const merchant = allowance.merchants().find((m) => m.id === agent.provider) ?? allowance.merchants()[0]
  const key = mode.value === 'sandbox' && !agent.key ? 'a9'.repeat(28) : agent.key.trim().toLowerCase()
  if (!/^[\x21-\x7e]{1,32}$/.test(agent.label)) return void (error.value = 'Name the agent with up to 32 letters, digits or dashes')
  if (!/^[0-9a-f]{56}$/.test(key)) return void (error.value = 'The agent’s key is a 56-character key hash')
  if (units === null || !merchant) return void (error.value = 'Enter the budget, like 50')
  void run(() => allowance.grantAgent({ label: agent.label, spenderKey: key, recipient: merchant.payoutAddress, maxSpend: units, interval: agent.interval }))
}

// Requests waiting for a decision.
async function approve(r: PermissionRequest) {
  if (!guard()) return
  await run(async () => {
    await allowance.grantAgent({ label: r.label, spenderKey: r.spenderKey, recipient: r.recipient, maxSpend: r.maxSpend, interval: r.interval, replaces: r.replaces })
    settle(r.id)
  })
}
function deny(r: PermissionRequest) {
  settle(r.id)
  notify({ kind: 'info', title: 'Request denied', body: `${r.from} keeps what it had. Nothing changed.` })
}
const payeeName = (address: string) => allowance.merchants().find((m) => m.payoutAddress === address)?.name ?? shortHash(address, 12, 6)

onMounted(() => {
  // A request that arrived as a link.
  const data = route.query.request
  if (typeof data === 'string') {
    const parsed = parseRequest(data)
    if (parsed) ask(parsed, symbol.value)
    void router.replace({ path: '/wallet', hash: '#requests' })
  }
})

const accountAddress = computed(() => deployment?.scripts?.accountAddress ?? '')
</script>

<template>
  <div class="wrap page">
    <div class="page-head">
      <div>
        <p class="label"><i class="sq" style="background: var(--c-sub)" />My wallet</p>
        <h1 class="h-lg">One wallet. <span class="it">Many allowances.</span></h1>
      </div>
      <div class="actions">
        <RouterLink to="/plans" class="btn btn--solid btn--sm"><Plus :stroke-width="1.5" /> Subscribe to a plan</RouterLink>
        <button class="btn btn--line btn--sm" @click="open('agent')"><Bot :stroke-width="1.5" /> Give an agent a budget</button>
      </div>
    </div>

    <!-- Loading: the shape of the page, shimmering -->
    <div v-if="loading" class="hero card" aria-busy="true">
      <div class="hero__in">
        <span class="label">Balance</span>
        <p class="hero__num skeleton">000.00 tUSD</p>
        <p class="skeleton" style="width: 280px">Reading the chain</p>
      </div>
    </div>

    <!-- No wallet of one's own yet -->
    <div v-else-if="!account" class="card empty-card">
      <h2 class="h-md">{{ wallet.connected.value || mode === 'sandbox' ? 'No Allowance wallet yet' : 'Nothing to show yet' }}</h2>
      <p class="c-muted">
        Your first subscription opens it: one balance you own, and a list of who may take how much. You can add funds, cancel any allowance or close it and
        get everything back at any time.
      </p>
      <div class="empty-card__cta">
        <RouterLink to="/plans" class="btn btn--solid">Browse plans</RouterLink>
        <button v-if="mode === 'live'" class="btn btn--line" @click="setMode('sandbox')">Try the sandbox first</button>
      </div>
    </div>

    <template v-else>
      <!-- The wallet -->
      <section class="hero card">
        <PixelWaves class="hero__waves" :cell="5" :dissolve="0.5" />
        <div class="hero__in">
          <div class="hero__top">
            <span class="label">Balance</span>
            <span v-if="mode === 'sandbox'" class="badge badge--sim">Sandbox · simulated</span>
            <span v-else-if="account.example && !canSign" class="badge badge--live"><i class="sq pulse" style="background: var(--c-token)" />Example wallet · live on {{ network.label }}</span>
            <span v-else class="badge badge--live"><i class="sq pulse" style="background: var(--c-token)" />Your wallet · {{ network.label }}</span>
          </div>
          <p class="hero__num"><span class="amt">{{ formatUnits(account.balance) }}</span> <small>{{ symbol }}</small></p>
          <p class="hero__sub">{{ covers }}</p>

          <div v-if="outflow.shares.length" class="split" role="img" :aria-label="`Share of the most each allowance can take per day`">
            <i v-for="s in outflow.shares" :key="s.row.id" :style="{ width: Math.max(s.share, 1.5) + '%', background: s.row.color }" :title="`${s.row.title}: up to ${formatUnits(s.row.maxSpend)} ${symbol} / ${formatInterval(s.row.interval)}`" />
          </div>

          <dl class="hero__facts">
            <div><dt>Allowances</dt><dd>{{ account.rows.length }}</dd></div>
            <div><dt>Owner</dt><dd class="mono">{{ account.owner === 'sandbox' ? 'you' : shortHash(account.owner, 8, 6) }}</dd></div>
            <div><dt>Locked ADA</dt><dd>{{ ada(account.lovelace) }} <span class="c-dim">back when you close</span></dd></div>
            <div v-if="mode === 'live' && accountAddress">
              <dt>On chain</dt>
              <dd><a :href="explorerAddress(accountAddress)" target="_blank" rel="noopener" class="link">Explorer <ArrowUpRight :size="12" :stroke-width="1.5" /></a></dd>
            </div>
          </dl>

          <div class="hero__actions">
            <button class="btn btn--solid btn--sm" @click="open('add')"><ArrowDownToLine :stroke-width="1.5" /> Add funds</button>
            <button class="btn btn--line btn--sm" @click="open('withdraw')"><ArrowUpFromLine :stroke-width="1.5" /> Withdraw</button>
            <button class="btn btn--ghost btn--sm" @click="open('close')"><Power :stroke-width="1.5" /> Close wallet</button>
            <span v-if="account.pending" class="badge"><i class="sq pulse" style="background: var(--c-queue)" />Waiting for the chain</span>
          </div>
        </div>
      </section>

      <!-- Trying to act on the example wallet -->
      <div v-if="gate && !canSign" class="card gate">
        <p>
          <b>This is the example wallet.</b> It belongs to the demo, so its buttons need its owner’s signature. Connect a wallet to manage your own, or switch
          to the sandbox and try every action with simulated transactions.
        </p>
        <div class="gate__cta">
          <WalletButton />
          <button class="btn btn--line btn--sm" @click="setMode('sandbox'); gate = false">Open the sandbox</button>
          <button class="btn btn--ghost btn--sm" aria-label="Close" @click="gate = false"><X :stroke-width="1.5" /></button>
        </div>
      </div>

      <!-- Add funds / withdraw -->
      <form v-if="panel === 'add' || panel === 'withdraw'" class="card panel" @submit.prevent="submitAmount">
        <label class="field">
          <span>{{ panel === 'add' ? 'Add to your wallet' : 'Take back to your own wallet' }} ({{ symbol }})</span>
          <input v-model="amount" class="input input--num" inputmode="decimal" placeholder="25" autofocus />
          <small v-if="panel === 'withdraw'">Up to {{ formatUnits(account.balance) }} {{ symbol }}. Allowances stay; they can only take what is left.</small>
          <small v-else-if="mode === 'live'">Your own wallet holds {{ formatUnits(walletTokens) }} {{ symbol }}.</small>
        </label>
        <div class="panel__cta">
          <button class="btn btn--solid" :disabled="busy">{{ busy ? 'Waiting…' : panel === 'add' ? 'Sign and add' : 'Sign and withdraw' }}</button>
          <button v-if="panel === 'add' && mode === 'live'" type="button" class="btn btn--line" :disabled="busy" @click="run(() => allowance.faucet(100_000_000n))">Get 100 test {{ symbol }}</button>
          <button type="button" class="btn btn--ghost" @click="panel = ''">Cancel</button>
        </div>
        <p v-if="error" class="err">{{ error }}</p>
      </form>

      <div v-if="panel === 'close'" class="card panel panel--warn">
        <p>
          Closing returns <b class="amt">{{ formatUnits(account.balance) }} {{ symbol }}</b> and <b>{{ ada(account.lovelace) }} ADA</b> to you and ends all
          {{ account.rows.length }} allowance{{ account.rows.length === 1 ? '' : 's' }}. No one can charge after that.
        </p>
        <div class="panel__cta">
          <button class="btn btn--danger" :disabled="busy" @click="run(() => allowance.close())">{{ busy ? 'Waiting…' : 'Sign and close' }}</button>
          <button class="btn btn--ghost" @click="panel = ''">Keep it open</button>
        </div>
        <p v-if="error" class="err">{{ error }}</p>
      </div>
    </template>

    <!-- A budget for an agent -->
    <form v-if="panel === 'agent'" class="card panel panel--agent" @submit.prevent="giveBudget">
      <div class="panel__title">
        <h2 class="h-md">Give an agent a budget</h2>
        <p class="c-dim">Your agent signs with its own key. It can spend up to the budget per period, only by paying this provider. It never holds your funds.</p>
      </div>
      <div class="panel__grid">
        <label class="field"><span>Agent name</span><input v-model="agent.label" class="input" maxlength="32" /></label>
        <label class="field">
          <span>Pays only</span>
          <select v-model="agent.provider" class="input">
            <option v-for="m in allowance.merchants()" :key="m.id" :value="m.id">{{ m.name }}</option>
          </select>
        </label>
        <label class="field"><span>Budget ({{ symbol }})</span><input v-model="agent.amount" class="input" inputmode="decimal" /></label>
        <label class="field">
          <span>Per</span>
          <select v-model.number="agent.interval" class="input">
            <option v-for="p in PERIODS" :key="p.ms" :value="p.ms">{{ p.label }}</option>
          </select>
        </label>
        <label class="field field--wide">
          <span>Agent’s key hash</span>
          <input v-model="agent.key" class="input mono" maxlength="56" :placeholder="mode === 'sandbox' ? 'left blank: a sample key is used in the sandbox' : '56 hex characters, from the agent’s wallet'" />
        </label>
      </div>
      <div class="panel__cta">
        <button class="btn btn--solid" :disabled="busy">{{ busy ? 'Waiting…' : 'Sign and give the budget' }}</button>
        <button type="button" class="btn btn--ghost" @click="panel = ''">Cancel</button>
      </div>
      <p v-if="error" class="err">{{ error }}</p>
    </form>

    <!-- Requests waiting for a decision -->
    <section v-if="requests.length" id="requests" class="section">
      <div class="section-title"><h2 class="h-md">Waiting for your decision</h2><span class="label">nothing changes until you sign</span></div>
      <div class="reqs">
        <article v-for="r in requests" :key="r.id" class="card req">
          <div class="req__text">
            <span class="badge badge--sim">Request</span>
            <p class="req__line">
              <b>{{ r.from }}</b> asks to spend up to <b class="amt">{{ formatUnits(r.maxSpend) }} {{ symbol }}</b> / {{ formatInterval(r.interval) }},
              only by paying <b>{{ payeeName(r.recipient) }}</b>.
            </p>
            <p v-if="r.reason" class="c-dim">“{{ r.reason }}”</p>
            <p v-if="r.replaces" class="c-dim">Replaces its current budget. The new period starts when you approve.</p>
          </div>
          <div class="req__cta">
            <button class="btn btn--solid" :disabled="busy" @click="approve(r)">Approve and sign</button>
            <button class="btn btn--ghost" @click="deny(r)">Deny</button>
          </div>
        </article>
      </div>
    </section>

    <template v-if="account">
      <section class="section">
        <div class="section-title">
          <h2 class="h-md">Allowances</h2>
          <span class="label">who may take how much, and only to whom</span>
        </div>
        <p v-if="!account.rows.length" class="c-dim">No one can take anything from this wallet. <RouterLink to="/plans" class="link">Subscribe to a plan</RouterLink></p>
        <div class="grid">
          <AllowanceCard v-for="r in account.rows" :key="r.id" :row="r" :balance="account.balance" :now="now" :symbol="symbol">
            <button class="btn btn--sm" :class="confirming === r.id ? 'btn--danger' : 'btn--ghost'" :disabled="busy" @click="revoke(r)" @blur="confirming = ''">
              {{ confirming === r.id ? 'Sign to confirm' : r.kind === 'agent' ? 'Revoke' : 'Cancel' }}
            </button>
            <RouterLink v-if="r.kind === 'agent'" to="/agent" class="btn btn--ghost btn--sm">Usage</RouterLink>
            <RouterLink v-else-if="r.merchantId" :to="`/merchant/${r.merchantId}`" class="btn btn--ghost btn--sm">Merchant view</RouterLink>
          </AllowanceCard>
        </div>
      </section>

      <section class="section">
        <ActivityList :events="events" :file="`allowance-wallet-${account.id.slice(0, 8)}.csv`" empty="Charges, deposits and changes show up here.">
          <template #title><h2 class="h-md">Activity</h2></template>
        </ActivityList>
      </section>
    </template>

    <p v-if="mode === 'live' && !hasLive" class="note">No deployment for this network.</p>
  </div>
</template>

<style scoped>
.hero { position: relative; overflow: hidden; }
.hero__waves { inset: 0; opacity: .5; mask-image: linear-gradient(to left, #000 0%, transparent 70%); -webkit-mask-image: linear-gradient(to left, #000 0%, transparent 70%); }
.hero__in { position: relative; display: grid; gap: 14px; padding: 28px; }
.hero__top { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.hero__num { font-size: clamp(44px, 7vw, 76px); letter-spacing: -0.045em; line-height: 1; }
.hero__num small { font-size: 16px; letter-spacing: 0; color: var(--g2); }
.hero__sub { color: var(--g1); margin-top: -4px; }
.split { display: flex; gap: 2px; height: 6px; max-width: 520px; }
.split i { display: block; border-radius: 1px; min-width: 3px; }
.hero__facts { display: flex; flex-wrap: wrap; gap: 10px 36px; padding-top: 14px; border-top: 1px solid var(--line); margin-top: 4px; }
.hero__facts dt { font-size: 12px; color: var(--g2); }
.hero__facts dd { margin-top: 2px; }
.hero__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 4px; }

.empty-card { display: grid; gap: 14px; padding: 40px 28px; max-width: 640px; }
.empty-card__cta { display: flex; flex-wrap: wrap; gap: 8px; }

.gate { display: grid; gap: 14px; padding: 18px; margin-top: 12px; border-color: rgba(234, 179, 8, .35); color: var(--g1); }
.gate b { color: var(--fg); font-weight: 500; }
.gate__cta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }

.panel { display: grid; gap: 18px; padding: 20px; margin-top: 12px; }
.panel--warn { color: var(--g1); border-color: rgba(239, 68, 68, .3); }
.panel--warn b { color: var(--fg); font-weight: 500; }
.panel--agent { margin: 0 0 12px; }
.panel__cta { display: flex; flex-wrap: wrap; gap: 8px; }
.panel__grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 18px; }
.field--wide { grid-column: 1 / -1; }
.panel__title { display: grid; gap: 4px; max-width: 640px; }
select.input { appearance: none; cursor: pointer; }
select.input option { background: var(--bg); color: var(--fg); }

.reqs { display: grid; gap: 10px; }
.req { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 18px; border-color: rgba(234, 179, 8, .4); }
.req__text { display: grid; gap: 6px; }
.req__line { font-size: 15px; line-height: 1.5; }
.req__line b { font-weight: 500; }
.req__cta { display: flex; gap: 6px; flex: none; }

.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 12px; }

@media (max-width: 860px) {
  .hero__in { padding: 20px; }
  .panel__grid { grid-template-columns: 1fr 1fr; }
  .req { flex-direction: column; align-items: flex-start; }
}
</style>
