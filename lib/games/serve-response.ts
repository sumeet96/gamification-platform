export type ServeResponseKind = 'success' | 'shortage' | 'exhausted' | 'temporary' | 'terminal'

type ServeBody = { ok?: unknown; error?: unknown; retryable?: unknown } | null

/** Classifies only a parsed serving response. Fetch and JSON parse failures are
 * temporary at their call sites. A shortage is established by BOTH the 409
 * status and the route's exact shortage code; error text alone is not proof. */
export function classifyServeResponse(
  status: number,
  body: ServeBody,
  successPayloadValid: boolean,
  shortageError: string,
  exhaustionError?: string,
): ServeResponseKind {
  if (status >= 200 && status < 300 && body?.ok !== false && successPayloadValid) return 'success'
  if (status === 409 && body?.error === shortageError) return 'shortage'
  if (status === 409 && exhaustionError && body?.error === exhaustionError) return 'exhausted'
  // Retryability is status-derived. A body flag must never turn an auth or
  // validation failure into a same-round retry (for example a malformed
  // proxy response shaped as 401 { retryable: true }).
  if (status >= 500 || (status >= 200 && status < 300) || status === 408 || status === 425 || status === 429) return 'temporary'
  return 'terminal'
}
