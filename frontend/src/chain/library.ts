/**
 * Lazy loader for the transaction libraries (~6 MB with WASM). They are only
 * fetched when a screen actually needs them, so the landing page stays light.
 */
let cache: Promise<{
  mesh: typeof import('@meshsdk/core')
  lib: typeof import('@contracts-library/meshjs')
}> | null = null

export function loadChainLibraries() {
  cache ??= Promise.all([import('@meshsdk/core'), import('@contracts-library/meshjs')]).then(([mesh, lib]) => ({
    mesh,
    lib,
  }))
  return cache
}

export interface LibraryPiece {
  name: string
  role: string
  available: boolean
}

/** The contracts-library builders Allowance composes, checked in the browser. */
export async function libraryPieces(): Promise<LibraryPiece[]> {
  const { lib } = await loadChainLibraries()
  const pieces: [keyof typeof lib, string][] = [
    ['smartWalletScript', 'The subscriber’s wallet: holds the funds, the subscriber is admin.'],
    ['walletMintParts', 'Subscribe: create the wallet with its rules.'],
    ['walletDepositParts', 'Top up the wallet.'],
    ['walletSpendParts', 'Charge: the merchant spends within the rules.'],
    ['walletCloseParts', 'Cancel: close the wallet, everything returns to the admin.'],
    ['fullRecipientAllowListScript', 'Rule: payments only to the merchant’s address.'],
    ['invokeWithdrawalScript', 'Runs a rule (ours included) as a withdraw-0 script.'],
  ]
  return pieces.map(([name, role]) => ({ name: String(name), role, available: typeof lib[name] === 'function' }))
}
