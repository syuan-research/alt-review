export type StoreErrorCode = "INVALID_INPUT" | "NOT_FOUND" | "CONFLICT";

/**
 * Typed domain/storage error so CLI and HTTP layers map status codes directly
 * instead of guessing from English error messages with regexes.
 */
export class StoreError extends Error {
  public readonly code: StoreErrorCode;

  constructor(code: StoreErrorCode, message: string) {
    super(message);
    this.name = "StoreError";
    this.code = code;
  }
}
