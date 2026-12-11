# Collector worker

The Allowance collector as a scheduled [Cloudflare Worker](https://developers.cloudflare.com/workers/).
Cardano scripts never run by themselves, so someone has to submit each charge.
This worker does it without a server to look after: Cloudflare wakes it once a
minute, it reads every open account, and it charges the allowances that are
due for every merchant whose Settings lists its key.

It runs the same pass as `just collector`
([`off-chain/src/collector.ts`](../off-chain/src/collector.ts)); only the host
differs.

| | |
| --- | --- |
| Schedule | every minute (`wrangler.jsonc`) |
| Reads the chain through | Koios, no key needed |
| Secret | `COLLECTOR_MNEMONIC`, the collector's key |
| What that key can do | charge inside each allowance's limit, paying the merchant. It holds only the ADA for fees |
| Public address | none: the schedule is all it needs |

## Commands

```sh
just dev       # run it locally; trigger a pass with
               #   curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"
just secret    # store the collector's key as the worker's secret (once)
just deploy    # publish it (after `npx wrangler login`)
just logs      # follow the deployed worker's log
```

`just dev` and `just secret` read the key from
`off-chain/.collector.<network>.local`, the file `just deploy` in the
repository root writes when it sets a merchant up. Neither file nor secret is
in git.

## Two things a Worker needs that Node does not

- **WebAssembly is uploaded, not compiled at run time.** The Cardano
  libraries carry their WebAssembly inside their JavaScript and compile it
  when they load, which Workers refuse. `scripts/extract-wasm.mjs` (run by
  every command above) loads the libraries once in Node, writes each module
  they compile to `src/wasm/`, and `src/wasm-shim.ts` hands the precompiled
  module back when the same bytes are asked for.
- **The libraries load inside the handler.** They draw random values as they
  start, which Workers only allow while handling an event.

## What it costs to run

A charge costs the collector about 1.6 ADA: the network fee (about 0.42 ADA)
plus the ADA that has to travel with the payment, which the merchant gets back
when it gathers its payments (`just -f off-chain/Justfile sweep`, or
`just keeper`). The collector's address has to be kept funded.
