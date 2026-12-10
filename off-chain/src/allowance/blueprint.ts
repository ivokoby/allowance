// The on-chain blueprint (CIP-57), bundled into this package at build time by
// scripts/bundle-blueprint.mjs from ../blueprint/plutus.json. It may be absent
// (the on-chain component has not been built yet): callers get a clear error
// instead of a crash at import time.

import { bundledBlueprint } from "../blueprint.generated.js";
import { AllowanceError } from "./errors.js";

export type Blueprint = {
  preamble: { title?: string; version?: string; plutusVersion?: string; [key: string]: unknown };
  validators: Array<{
    title: string;
    compiledCode: string;
    hash: string;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
};

/** Whether the build bundled a blueprint. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/** The blueprint lists a validator once per handler; they share the same code. */
function codeOf(name: string, blueprint: Blueprint | null): string {
  const validator = blueprint?.validators.find((v) => v.title.startsWith(`${name}.${name}.`));
  if (!validator) {
    throw new AllowanceError(
      "INVALID_INPUT",
      `The ${name} validator is not in the blueprint. Run \`just build\` first.`,
    );
  }
  return validator.compiledCode;
}

/** The compiled code of the `account` validator (it has no parameters). */
export function accountCode(blueprint: Blueprint | null = bundledBlueprint): string {
  return codeOf("account", blueprint);
}

/** The compiled code of the `allowances` rule, before its parameter (the account script) is applied. */
export function allowancesCode(blueprint: Blueprint | null = bundledBlueprint): string {
  return codeOf("allowances", blueprint);
}

/** Hashes of the validators as the blueprint lists them (the rule's is before its parameter is applied). */
export function blueprintHashes(blueprint: Blueprint | null = bundledBlueprint): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const name of ["account", "allowances"]) {
    const validator = blueprint?.validators.find((v) => v.title.startsWith(`${name}.${name}.`));
    if (validator) hashes[name] = validator.hash;
  }
  return hashes;
}
