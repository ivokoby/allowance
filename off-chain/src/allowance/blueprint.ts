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

/**
 * The unparameterised compiled code of our `token_period_limit` rule. The
 * blueprint lists it once per handler (publish, withdraw, else); they share
 * the same code.
 */
export function tokenPeriodLimitCode(blueprint: Blueprint | null = bundledBlueprint): string {
  const validator = blueprint?.validators.find((v) =>
    v.title.startsWith("token_period_limit.token_period_limit."),
  );
  if (!validator) {
    throw new AllowanceError(
      "INVALID_INPUT",
      "The token_period_limit validator is not in the blueprint. Run `just build` first.",
    );
  }
  return validator.compiledCode;
}
