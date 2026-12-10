/** Why an Allowance action could not be built or a subscription is not usable. */
export type AllowanceErrorCode =
  /** Nothing can be charged right now (already charged this period, or before the start). */
  | "NOT_DUE"
  /** The wallet holds less of the token than the charge or the request needs. */
  | "INSUFFICIENT_BALANCE"
  /** The account's rules are not the expected ones (forged, or unreadable). */
  | "RULES_MODIFIED"
  /** No account UTxO at the derived address (closed, or never created). */
  | "WALLET_NOT_FOUND"
  /** The account's table has no row for this plan or label (never added, or removed). */
  | "ALLOWANCE_NOT_FOUND"
  /** The account already has this exact allowance. */
  | "ALREADY_SUBSCRIBED"
  /** The merchant's Settings UTxO is missing. */
  | "SETTINGS_NOT_FOUND"
  /** The current period ends too soon to fit a charge in it; retry in the next one. */
  | "WINDOW_TOO_SHORT"
  /** The signing wallet is not the one this action needs (e.g. not one of the merchant's charging keys). */
  | "WRONG_PAYER"
  /** A charge larger than what is left of the period's budget. */
  | "OVER_LIMIT"
  /** A value given to the SDK is not usable. */
  | "INVALID_INPUT"
  /** The transaction could not be built: a script rejected it, or funds are missing. */
  | "TX_REJECTED";

export class AllowanceError extends Error {
  readonly code: AllowanceErrorCode;

  constructor(code: AllowanceErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AllowanceError";
    this.code = code;
  }
}

/**
 * Turn a failure of `builder.build` into an AllowanceError with a message a
 * person can act on. MeshJS errors carry a `code` (e.g. EVALUATION_FAILED when a
 * script says no, INSUFFICIENT_FUNDS when the payer cannot cover the outputs).
 */
export function wrapBuildError(action: string, error: unknown): AllowanceError {
  if (error instanceof AllowanceError) return error;
  const code = String((error as { code?: unknown })?.code ?? "");
  const detail = error instanceof Error ? error.message : String(error);
  let reason: string;
  switch (code) {
    case "EVALUATION_FAILED":
      reason = "the on-chain rules rejected it";
      break;
    case "INSUFFICIENT_FUNDS":
    case "INSUFFICIENT_COLLATERAL":
      reason = "the paying wallet does not have enough ADA (keep at least 5 ADA free for collateral)";
      break;
    case "TX_TOO_LARGE":
    case "MAX_TX_SIZE":
      reason = "the transaction is too large (try consolidating the wallet's UTxOs)";
      break;
    default:
      reason = code ? `${code.toLowerCase().replace(/_/g, " ")}` : "it could not be built";
  }
  return new AllowanceError("TX_REJECTED", `Could not ${action}: ${reason}. ${detail}`.trim(), {
    cause: error,
  });
}
