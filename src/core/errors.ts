/** Every network or API failure becomes an ApiError (docs/blueprint/01-architecture.md, error model). */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public requestId?: string,
    /** The API's error object, for fields such as billed_stages. */
    public details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = "ApiError"
  }
}

const SECRET_PATTERNS: RegExp[] = [
  /sk-rr-(?:mgmt-|v1-)?[A-Za-z0-9_\-]{6,}/g,
  /(Bearer\s+)[A-Za-z0-9._\-]{8,}/gi,
]

/** Replace API keys and bearer tokens with a marker. Used on logs, session files and error output. */
export function redact(s: string): string {
  let out = s
  out = out.replace(SECRET_PATTERNS[0], "[redacted-key]")
  out = out.replace(SECRET_PATTERNS[1], "$1[redacted]")
  return out
}

export function isAbort(e: unknown): boolean {
  return e instanceof Error && (e.name === "AbortError" || (e as { code?: string }).code === "ABORT_ERR")
}
