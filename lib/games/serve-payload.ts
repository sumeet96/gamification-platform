type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function areUniqueNonEmptyStrings(values: unknown[], expectedLength?: number): values is string[] {
  if (expectedLength !== undefined && values.length !== expectedLength) return false
  if (!values.every(isNonEmptyString)) return false
  return new Set(values).size === values.length
}

/** Every stateful board response identifies the server-owned attempt it is
 * rendering. Clients use this only for lifecycle reconciliation; tokens and
 * finalizers remain the authority for scoring and terminal events. */
function hasBoardAttemptLifecycle(value: UnknownRecord): boolean {
  return isNonEmptyString(value.attemptSessionId)
    && isIntegerInRange(value.clientRound, 1, 2_147_483_647)
    && isIntegerInRange(value.boardOrdinal, 1, 2_147_483_647)
    && typeof value.createdByRequest === 'boolean'
}

/** The quiz can render any pool with at least one valid, answerable MCQ. */
export function isQuizServePayload(value: unknown): boolean {
  if (!isRecord(value) || !Array.isArray(value.questions) || value.questions.length === 0) return false
  const questionIds: string[] = []
  const valid = value.questions.every((question) => {
    if (!isRecord(question) || !isNonEmptyString(question.id) || !isNonEmptyString(question.stem)) return false
    questionIds.push(question.id)
    if (!Array.isArray(question.options) || question.options.length < 2) return false
    if (!areUniqueNonEmptyStrings(question.options)) return false
    if (!(question.difficulty === null || isIntegerInRange(question.difficulty, 1, 5))) return false
    return question.topic === undefined || question.topic === null || typeof question.topic === 'string'
  })
  return valid && new Set(questionIds).size === questionIds.length
}

/** Choose the Word's route contract is exactly one term plus three distractors. */
export function isWordServePayload(value: unknown): boolean {
  if (!isRecord(value) || value.ok !== true) return false
  return isNonEmptyString(value.itemId)
    && isNonEmptyString(value.clue)
    && isNonEmptyString(value.token)
    && Array.isArray(value.options)
    && areUniqueNonEmptyStrings(value.options, 4)
}

export function isMatchServePayload(value: unknown): boolean {
  if (!isRecord(value) || value.ok !== true || !isNonEmptyString(value.boardToken)) return false
  if (!hasBoardAttemptLifecycle(value)) return false
  if (!Array.isArray(value.clues) || value.clues.length !== 6) return false
  // Duplicate display strings are valid when distinct content items happen to
  // share a term. The client gives the six tiles synthetic identities for this
  // exact case; only clue item ids must be unique.
  if (!Array.isArray(value.terms) || value.terms.length !== 6 || !value.terms.every(isNonEmptyString)) return false

  const itemIds: string[] = []
  for (const clue of value.clues) {
    if (!isRecord(clue) || !isNonEmptyString(clue.itemId) || !isNonEmptyString(clue.clue)) return false
    itemIds.push(clue.itemId)
  }
  return new Set(itemIds).size === itemIds.length
}

export function isConnectionsServePayload(value: unknown): boolean {
  if (!isRecord(value) || value.ok !== true) return false
  if (!hasBoardAttemptLifecycle(value)) return false
  if (!isNonEmptyString(value.boardId) || !isNonEmptyString(value.boardToken)) return false
  if (!isIntegerInRange(value.progressVersion, 0, Number.MAX_SAFE_INTEGER)
    || !isIntegerInRange(value.mistakes, 0, Number.MAX_SAFE_INTEGER)
    || typeof value.observationsComplete !== 'boolean'
    || !Array.isArray(value.solvedGroups)) return false
  if (!Array.isArray(value.tiles) || value.tiles.length !== 16) return false

  if (value.lever !== 'time' && value.lever !== 'none') return false
  if (value.lever === 'time') {
    if (!isIntegerInRange(value.remainingTimeSeconds, 0, Number.MAX_SAFE_INTEGER)) return false
    if (!isIntegerInRange(value.deadlineAtEpochMs, 0, Number.MAX_SAFE_INTEGER)
      || !isIntegerInRange(value.measuredAtEpochMs, 0, Number.MAX_SAFE_INTEGER)) return false
    if (typeof value.processingTimeMs !== 'number'
      || !Number.isFinite(value.processingTimeMs)
      || value.processingTimeMs < 0) return false
    const measuredRemainingSeconds = Math.max(
      0,
      Math.ceil((value.deadlineAtEpochMs - value.measuredAtEpochMs) / 1000),
    )
    if (value.remainingTimeSeconds !== measuredRemainingSeconds) return false
  } else {
    if (value.remainingTimeSeconds !== null
      || value.deadlineAtEpochMs !== null
      || value.measuredAtEpochMs !== null
      || value.processingTimeMs !== null) return false
  }

  const itemIds: string[] = []
  for (const tile of value.tiles) {
    if (!isRecord(tile) || !isNonEmptyString(tile.contentItemId) || !isNonEmptyString(tile.text)) return false
    itemIds.push(tile.contentItemId)
  }
  if (new Set(itemIds).size !== itemIds.length) return false
  return value.solvedGroups.every((group) => isRecord(group)
    && isNonEmptyString(group.groupId) && isIntegerInRange(group.groupOrdinal, 0, 3)
    && isNonEmptyString(group.label) && Array.isArray(group.tileIds)
    && group.tileIds.length === 4 && group.tileIds.every(isNonEmptyString))
}

export function isCrosswordServePayload(value: unknown): boolean {
  if (!isRecord(value) || value.ok !== true) return false
  if (!hasBoardAttemptLifecycle(value)) return false
  if (!isNonEmptyString(value.boardId) || !isNonEmptyString(value.boardToken)) return false
  if (!isIntegerInRange(value.width, 1, Number.MAX_SAFE_INTEGER)
    || !isIntegerInRange(value.height, 1, Number.MAX_SAFE_INTEGER)) return false
  if (value.timeLimitSeconds !== null && (typeof value.timeLimitSeconds !== 'number' || !Number.isFinite(value.timeLimitSeconds) || value.timeLimitSeconds < 0)) return false
  if (!Array.isArray(value.entries) || value.entries.length === 0) return false

  const itemIds: string[] = []
  for (const entry of value.entries) {
    if (!isRecord(entry)) return false
    if (!isNonEmptyString(entry.contentItemId) || !isNonEmptyString(entry.clue)) return false
    if (!isIntegerInRange(entry.x, 0, value.width - 1) || !isIntegerInRange(entry.y, 0, value.height - 1)) return false
    if (entry.direction !== 'H' && entry.direction !== 'V') return false
    if (!isIntegerInRange(entry.length, 1, Math.max(value.width, value.height))) return false
    if (!isIntegerInRange(entry.ordinal, 1, Number.MAX_SAFE_INTEGER)) return false
    if (entry.direction === 'H' && entry.x + entry.length > value.width) return false
    if (entry.direction === 'V' && entry.y + entry.length > value.height) return false
    itemIds.push(entry.contentItemId)
  }
  return new Set(itemIds).size === itemIds.length
}
