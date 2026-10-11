/** A duplicate without the full committed result must remain retryable. */
export function isConnectionsCompletion(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const data = value as Record<string, unknown>
  return (data.ok === true || data.duplicate === true)
    && ['groupsSolved', 'mistakes', 'accrual', 'mistakeCost', 'bonus', 'floor', 'net', 'potential']
      .every((key) => typeof data[key] === 'number' && Number.isSafeInteger(data[key]))
    && (data.groupsSolved as number) >= 0 && (data.groupsSolved as number) <= 4
    && (data.mistakes as number) >= 0
    && typeof data.perfect === 'boolean' && typeof data.roundStopped === 'boolean'
    && ['solved', 'budget', 'abandoned'].includes(data.terminalReason as string)
    && typeof data.timedOut === 'boolean' && typeof data.previouslySolved === 'boolean'
    && data.net === (data.accrual as number) + (data.bonus as number)
      + (data.mistakeCost as number) + (data.floor as number)
}
