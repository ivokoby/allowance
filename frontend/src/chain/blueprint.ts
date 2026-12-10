/**
 * Reads ../blueprint/plutus.json, the on-chain → off-chain contract (AGENTS.md
 * golden rule 1). It only exists after `just build`, so a missing file is a
 * normal state (golden rule 2): we return null instead of failing the build.
 */
export interface BlueprintValidator {
  title: string
  hash: string
  compiledCode: string
  parameters?: { title: string }[]
}

export interface Blueprint {
  preamble: { title: string; version: string; plutusVersion: string; compiler?: { name: string; version: string } }
  validators: BlueprintValidator[]
}

// A glob with no match resolves to {}, so the app still builds without the file.
const found = import.meta.glob<Blueprint>('../../../blueprint/plutus.json', { eager: true, import: 'default' })

export const blueprint: Blueprint | null = Object.values(found)[0] ?? null

/** Our own validators, one entry per script (the blueprint repeats each per handler). */
export function allowanceValidators(): BlueprintValidator[] {
  if (!blueprint) return []
  const seen = new Set<string>()
  return blueprint.validators.filter((v) => {
    if (v.title.startsWith('giftcard.') || seen.has(v.hash)) return false
    seen.add(v.hash)
    return true
  })
}
