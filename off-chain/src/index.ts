// Library entry point: the Allowance SDK, with no Node-only dependencies, so the
// same code builds transactions in a browser (signed with a CIP-30 wallet) and
// in Node (the CLI and the collector, signed with a mnemonic):
//
//   import { subscribe, charge, verifySubscription } from "allowance-off-chain";
//
// Node-only helpers (environment, files, the CLI's wallet) live behind the
// "allowance-off-chain/node" subpath so they never reach a browser bundle.
export * from "./allowance/index.js";
export * from "./deployment.js";
