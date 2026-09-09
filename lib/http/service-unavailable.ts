export const SERVICE_UNAVAILABLE_ERROR = 'service unavailable'

export function serviceUnavailable() {
  return Response.json(
    { ok: false, error: SERVICE_UNAVAILABLE_ERROR, retryable: true },
    { status: 503 }
  )
}
