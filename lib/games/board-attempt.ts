import { randomBytes, randomUUID } from 'node:crypto'
import type { NeonQueryFunction } from '@neondatabase/serverless'
import type { EventLever } from '@/lib/game/engine'
import type { BoardPair } from '@/lib/games/match'
import type { BoardPoints, GridPoints, PartitionBoardPoints } from '@/lib/games/registry'

type Sql = NeonQueryFunction<false, false>

export type BoardGameType = 'match' | 'connections' | 'crossword'
export type BoardAttemptState = 'open' | 'closed'
export type BoardAttemptTerminalReason = 'submitted' | 'solved' | 'budget' | 'abandoned'
export type BoardAttemptTerminalSource = 'client' | 'pagehide' | 'expiry' | 'superseded'

export interface MatchAttemptScoringSnapshot {
  schemaVersion: 1
  gameType: 'match'
  pairs: BoardPair[]
  /** Exact order of the terms shown to the student. */
  termOrder: string[]
  points: BoardPoints
}

export interface ConnectionsAttemptScoringSnapshot {
  schemaVersion: 1
  gameType: 'connections'
  boardId: string
  groups: Array<{
    groupId: string
    label: string
    ordinal: number
    members: Array<{ contentItemId: string; text: string }>
  }>
  /** Exact content-item order shown to the student. */
  tileOrder: string[]
  points: PartitionBoardPoints
}

export interface CrosswordAttemptScoringSnapshot {
  schemaVersion: 1
  gameType: 'crossword'
  boardId: string
  width: number
  height: number
  entries: Array<{
    contentItemId: string
    clue: string
    x: number
    y: number
    direction: 'H' | 'V'
    /** Server-only answer fragment. Never serialize a scoring snapshot. */
    answer: string
    ordinal: number
  }>
  points: GridPoints
  /** The fixed serve-time bonus window, in seconds. */
  timeWindowSeconds: number | null
}

export type BoardAttemptScoringSnapshot =
  | MatchAttemptScoringSnapshot
  | ConnectionsAttemptScoringSnapshot
  | CrosswordAttemptScoringSnapshot

export interface MatchAttemptProgressSnapshot {
  schemaVersion: 1
  gameType: 'match'
  placements: Record<string, string | null>
}

export interface ConnectionsAttemptProgressSnapshot {
  schemaVersion: 1
  gameType: 'connections'
  solvedGroupIds: string[]
  mistakes: number
}

export interface CrosswordAttemptProgressSnapshot {
  schemaVersion: 1
  gameType: 'crossword'
  /** Sparse acknowledged grid keyed as "x,y". */
  cells: Record<string, string>
  /** Entries permanently forced wrong by committed hard checks. */
  hardCheckedItemIds: string[]
  checksUsed: number
}

export type BoardAttemptProgressSnapshot =
  | MatchAttemptProgressSnapshot
  | ConnectionsAttemptProgressSnapshot
  | CrosswordAttemptProgressSnapshot

export interface BoardAttempt {
  id: string
  studentId: string
  courseId: string
  sessionId: string
  gameType: BoardGameType
  clientRound: number
  boardOrdinal: number
  boardId: string | null
  servedItemIds: string[]
  shuffleSeed: string | null
  currentTokenNonce: string
  anchorNonce: string
  mode: string | null
  lever: EventLever | null
  difficultyLevel: number | null
  timeLimit: number | null
  scoringSnapshot: BoardAttemptScoringSnapshot
  snapshotVersion: 1
  currentProgressVersion: number
  tokenEventId: string
  serveEventId: string
  openedAt: Date
  /** Timed-game scoring cutoff, distinct from the stale-attempt lifecycle expiry. */
  deadlineAt: Date | null
  expiresAt: Date
  lastActivityAt: Date
  state: BoardAttemptState
  terminalReason: BoardAttemptTerminalReason | null
  terminalSource: BoardAttemptTerminalSource | null
  terminalAt: Date | null
  completionEventId: string | null
  roundStopEventId: string | null
}

export interface BoardAttemptBinding {
  attemptId: string
  studentId: string
  courseId: string
  gameType: BoardGameType
  nonce: string
  boardId: string | null
  itemIds: readonly string[]
}

export interface AcknowledgedBoardProgress {
  version: number
  eventId: string
  acknowledgedAt: Date
  /** False means an exact retry read the already-committed acknowledgement. */
  inserted: boolean
}

type AttemptRow = {
  id: string
  student_id: string
  course_id: string | number
  session_id: string
  game_type: BoardGameType
  client_round: number
  board_ordinal: number
  board_id: string | null
  served_item_ids: string[]
  shuffle_seed: string | number | null
  current_token_nonce: string
  anchor_nonce: string
  mode: string | null
  lever: EventLever | null
  difficulty_level: number | null
  time_limit: number | null
  scoring_snapshot: unknown
  snapshot_version: number
  current_progress_version: number
  token_event_id: string | number
  serve_event_id: string | number
  opened_at: Date | string
  deadline_at: Date | string | null
  expires_at: Date | string
  last_activity_at: Date | string
  state: BoardAttemptState
  terminal_reason: BoardAttemptTerminalReason | null
  terminal_source: BoardAttemptTerminalSource | null
  terminal_at: Date | string | null
  completion_event_id: string | number | null
  round_stop_event_id: string | number | null
}

const ATTEMPT_COLUMNS = `id, student_id, course_id, session_id, game_type, client_round, board_ordinal,
  board_id, served_item_ids, shuffle_seed, current_token_nonce, anchor_nonce, mode, lever,
  difficulty_level, time_limit, scoring_snapshot, snapshot_version, current_progress_version,
  token_event_id, serve_event_id, opened_at, deadline_at, expires_at, last_activity_at, state, terminal_reason,
  terminal_source, terminal_at, completion_event_id, round_stop_event_id`

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function isFiniteInteger(value: unknown, minimum = Number.MIN_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

function isBoardPoints(value: unknown): value is BoardPoints {
  if (!isRecord(value) || value.kind !== 'board') return false
  return ['perPair', 'perfectBonus', 'floorAtOrBelow', 'floorPenalty']
    .every((key) => isFiniteInteger(value[key]))
}

function isPartitionPoints(value: unknown): value is PartitionBoardPoints {
  if (!isRecord(value) || value.kind !== 'partition') return false
  return ['perGroup', 'perfectBonus', 'mistakePenalty', 'maxMistakes', 'floorAtOrBelow', 'floorPenalty']
    .every((key) => isFiniteInteger(value[key]))
}

function isGridPoints(value: unknown): value is GridPoints {
  if (!isRecord(value) || value.kind !== 'grid') return false
  return ['perEntry', 'perWrong', 'perfectBonus', 'softCheckBudget', 'hardCheckBudget', 'perUnusedCheck', 'maxTimeBonus']
    .every((key) => isFiniteInteger(value[key]))
}

export function readBoardAttemptScoringSnapshot(value: unknown): BoardAttemptScoringSnapshot | null {
  if (!isRecord(value) || value.schemaVersion !== 1) return null
  if (value.gameType === 'match') {
    if (!Array.isArray(value.pairs) || !isStringArray(value.termOrder) || !isBoardPoints(value.points)) return null
    const pairs: BoardPair[] = []
    for (const rawPair of value.pairs) {
      if (!isRecord(rawPair) || typeof rawPair.itemId !== 'string' || typeof rawPair.clue !== 'string'
        || typeof rawPair.term !== 'string' || !isStringArray(rawPair.variants)) return null
      pairs.push({ itemId: rawPair.itemId, clue: rawPair.clue, term: rawPair.term, variants: rawPair.variants })
    }
    return { schemaVersion: 1, gameType: 'match', pairs, termOrder: value.termOrder, points: value.points }
  }
  if (value.gameType === 'connections') {
    if (typeof value.boardId !== 'string' || !Array.isArray(value.groups)
      || !isStringArray(value.tileOrder) || !isPartitionPoints(value.points)) return null
    const groups: ConnectionsAttemptScoringSnapshot['groups'] = []
    for (const rawGroup of value.groups) {
      if (!isRecord(rawGroup) || typeof rawGroup.groupId !== 'string' || typeof rawGroup.label !== 'string'
        || !isFiniteInteger(rawGroup.ordinal, 0) || !Array.isArray(rawGroup.members)) return null
      const members: Array<{ contentItemId: string; text: string }> = []
      for (const rawMember of rawGroup.members) {
        if (!isRecord(rawMember) || typeof rawMember.contentItemId !== 'string' || typeof rawMember.text !== 'string') return null
        members.push({ contentItemId: rawMember.contentItemId, text: rawMember.text })
      }
      groups.push({ groupId: rawGroup.groupId, label: rawGroup.label, ordinal: rawGroup.ordinal, members })
    }
    return {
      schemaVersion: 1, gameType: 'connections', boardId: value.boardId,
      groups, tileOrder: value.tileOrder, points: value.points,
    }
  }
  if (value.gameType === 'crossword') {
    if (typeof value.boardId !== 'string' || !isFiniteInteger(value.width, 1) || !isFiniteInteger(value.height, 1)
      || !Array.isArray(value.entries) || !isGridPoints(value.points)
      || (value.timeWindowSeconds !== null && !isFiniteInteger(value.timeWindowSeconds, 0))) return null
    const entries: CrosswordAttemptScoringSnapshot['entries'] = []
    for (const rawEntry of value.entries) {
      if (!isRecord(rawEntry) || typeof rawEntry.contentItemId !== 'string' || typeof rawEntry.clue !== 'string'
        || !isFiniteInteger(rawEntry.x, 0) || !isFiniteInteger(rawEntry.y, 0)
        || (rawEntry.direction !== 'H' && rawEntry.direction !== 'V')
        || typeof rawEntry.answer !== 'string' || !isFiniteInteger(rawEntry.ordinal, 0)) return null
      entries.push({
        contentItemId: rawEntry.contentItemId, clue: rawEntry.clue, x: rawEntry.x, y: rawEntry.y,
        direction: rawEntry.direction, answer: rawEntry.answer, ordinal: rawEntry.ordinal,
      })
    }
    return {
      schemaVersion: 1, gameType: 'crossword', boardId: value.boardId, width: value.width,
      height: value.height, entries, points: value.points, timeWindowSeconds: value.timeWindowSeconds,
    }
  }
  return null
}

export function readBoardAttemptProgressSnapshot(value: unknown): BoardAttemptProgressSnapshot | null {
  if (!isRecord(value) || value.schemaVersion !== 1) return null
  if (value.gameType === 'match') {
    if (!isRecord(value.placements)) return null
    const placements: Record<string, string | null> = {}
    for (const [itemId, term] of Object.entries(value.placements)) {
      if (term !== null && typeof term !== 'string') return null
      placements[itemId] = term
    }
    return { schemaVersion: 1, gameType: 'match', placements }
  }
  if (value.gameType === 'connections') {
    if (!isStringArray(value.solvedGroupIds) || !isFiniteInteger(value.mistakes, 0)) return null
    return { schemaVersion: 1, gameType: 'connections', solvedGroupIds: value.solvedGroupIds, mistakes: value.mistakes }
  }
  if (value.gameType === 'crossword') {
    if (!isRecord(value.cells) || !isStringArray(value.hardCheckedItemIds) || !isFiniteInteger(value.checksUsed, 0)) return null
    const cells: Record<string, string> = {}
    for (const [coordinate, letter] of Object.entries(value.cells)) {
      if (!/^\d+,\d+$/.test(coordinate) || typeof letter !== 'string' || [...letter].length !== 1) return null
      cells[coordinate] = letter
    }
    return {
      schemaVersion: 1, gameType: 'crossword', cells,
      hardCheckedItemIds: value.hardCheckedItemIds, checksUsed: value.checksUsed,
    }
  }
  return null
}

function snapshotItemIds(snapshot: BoardAttemptScoringSnapshot): string[] {
  if (snapshot.gameType === 'match') return snapshot.pairs.map((pair) => pair.itemId).sort()
  if (snapshot.gameType === 'connections') {
    return snapshot.groups.flatMap((group) => group.members.map((member) => member.contentItemId)).sort()
  }
  return snapshot.entries.map((entry) => entry.contentItemId).sort()
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const sortedLeft = [...left].sort()
  const sortedRight = [...right].sort()
  return sortedLeft.every((value, index) => value === sortedRight[index])
}

function rowToAttempt(row: AttemptRow): BoardAttempt | null {
  const scoringSnapshot = readBoardAttemptScoringSnapshot(row.scoring_snapshot)
  if (!scoringSnapshot || scoringSnapshot.gameType !== row.game_type) return null
  if (!isStringArray(row.served_item_ids) || !sameStrings(row.served_item_ids, snapshotItemIds(scoringSnapshot))) return null
  if (!isFiniteInteger(row.client_round, 1) || !isFiniteInteger(row.board_ordinal, 1)
    || row.snapshot_version !== 1 || !isFiniteInteger(row.current_progress_version, 0)) return null
  const openedAt = new Date(row.opened_at)
  const deadlineAt = row.deadline_at === null ? null : new Date(row.deadline_at)
  const expiresAt = new Date(row.expires_at)
  const lastActivityAt = new Date(row.last_activity_at)
  const terminalAt = row.terminal_at === null ? null : new Date(row.terminal_at)
  if ([openedAt, ...(deadlineAt ? [deadlineAt] : []), expiresAt, lastActivityAt, ...(terminalAt ? [terminalAt] : [])]
    .some((date) => Number.isNaN(date.getTime()))) return null
  return {
    id: row.id, studentId: row.student_id, courseId: String(row.course_id), sessionId: row.session_id,
    gameType: row.game_type, clientRound: row.client_round, boardOrdinal: row.board_ordinal,
    boardId: row.board_id, servedItemIds: [...row.served_item_ids].sort(),
    shuffleSeed: row.shuffle_seed === null ? null : String(row.shuffle_seed),
    currentTokenNonce: row.current_token_nonce, anchorNonce: row.anchor_nonce,
    mode: row.mode, lever: row.lever, difficultyLevel: row.difficulty_level, timeLimit: row.time_limit,
    scoringSnapshot, snapshotVersion: 1, currentProgressVersion: row.current_progress_version,
    tokenEventId: String(row.token_event_id), serveEventId: String(row.serve_event_id),
    openedAt, deadlineAt, expiresAt, lastActivityAt, state: row.state, terminalReason: row.terminal_reason,
    terminalSource: row.terminal_source, terminalAt,
    completionEventId: row.completion_event_id === null ? null : String(row.completion_event_id),
    roundStopEventId: row.round_stop_event_id === null ? null : String(row.round_stop_event_id),
  }
}

export function isBoardOrdinal(value: string | null): value is string {
  if (value === null || !/^[1-9]\d*$/.test(value)) return false
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed <= 2_147_483_647
}

export function isAttemptExpired(attempt: Pick<BoardAttempt, 'expiresAt'>, now = new Date()): boolean {
  return attempt.expiresAt.getTime() <= now.getTime()
}

/** The scoring deadline is set once by the serving transaction. It is separate
 * from `expiresAt`, which remains the longer stale-attempt lifecycle limit. */
export function isAttemptDeadlineExpired(attempt: Pick<BoardAttempt, 'deadlineAt'>, now = new Date()): boolean {
  return attempt.deadlineAt !== null && attempt.deadlineAt.getTime() <= now.getTime()
}

export function isAttemptTerminalExpired(attempt: Pick<BoardAttempt, 'deadlineAt' | 'expiresAt'>, now = new Date()): boolean {
  return isAttemptExpired(attempt, now) || isAttemptDeadlineExpired(attempt, now)
}

export function validateBoardAttemptBinding(attempt: BoardAttempt, binding: BoardAttemptBinding): boolean {
  if (attempt.id !== binding.attemptId || attempt.studentId !== binding.studentId
    || attempt.courseId !== String(binding.courseId) || attempt.gameType !== binding.gameType
    || attempt.currentTokenNonce !== binding.nonce) return false
  if (attempt.boardId !== binding.boardId) return false
  return sameStrings(attempt.servedItemIds, binding.itemIds)
}

function crosswordCellKeys(snapshot: CrosswordAttemptScoringSnapshot): Set<string> {
  const keys = new Set<string>()
  for (const entry of snapshot.entries) {
    for (let offset = 0; offset < entry.answer.length; offset++) {
      const x = entry.direction === 'H' ? entry.x + offset : entry.x
      const y = entry.direction === 'V' ? entry.y + offset : entry.y
      keys.add(`${x},${y}`)
    }
  }
  return keys
}

/** Validates editable state only against the immutable serve-time snapshot.
 * It never compares with live content rows, which may be retired or edited
 * after serve. Placement/grid contents may change between versions; callers
 * enforce monotonic acknowledgement by incrementing the version exactly once. */
export function validateBoardProgressAgainstAttempt(
  attempt: BoardAttempt,
  progress: BoardAttemptProgressSnapshot,
): boolean {
  const scoring = attempt.scoringSnapshot
  if (scoring.gameType !== progress.gameType || attempt.gameType !== progress.gameType) return false
  if (progress.gameType === 'match' && scoring.gameType === 'match') {
    if (!sameStrings(Object.keys(progress.placements), attempt.servedItemIds)) return false
    const allowedTerms = new Set(scoring.termOrder)
    const placed = Object.values(progress.placements).filter((term): term is string => term !== null)
    return placed.every((term) => allowedTerms.has(term)) && new Set(placed).size === placed.length
  }
  if (progress.gameType === 'connections' && scoring.gameType === 'connections') {
    const allowedGroups = new Set(scoring.groups.map((group) => group.groupId))
    return progress.mistakes <= scoring.points.maxMistakes
      && new Set(progress.solvedGroupIds).size === progress.solvedGroupIds.length
      && progress.solvedGroupIds.every((id) => allowedGroups.has(id))
  }
  if (progress.gameType === 'crossword' && scoring.gameType === 'crossword') {
    const allowedCells = crosswordCellKeys(scoring)
    const allowedEntries = new Set(scoring.entries.map((entry) => entry.contentItemId))
    const totalChecks = scoring.points.softCheckBudget + scoring.points.hardCheckBudget
    return progress.checksUsed <= totalChecks
      && progress.hardCheckedItemIds.length <= scoring.points.hardCheckBudget
      && new Set(progress.hardCheckedItemIds).size === progress.hardCheckedItemIds.length
      && progress.hardCheckedItemIds.every((id) => allowedEntries.has(id))
      && Object.keys(progress.cells).every((key) => allowedCells.has(key))
  }
  return false
}

/** Serve routes call this before touching the live content pool. The immutable
 * snapshot remains the source of truth even when its source rows were retired
 * or approval was withdrawn after serve. Expired rows are intentionally
 * returned so the game-specific finalizer can close them synchronously. */
export async function loadCurrentBoardAttempt(sql: Sql, input: {
  studentId: string
  courseId: string
  gameType: BoardGameType
}): Promise<BoardAttempt | null> {
  const rows = await sql.query(`
    select ${ATTEMPT_COLUMNS}
    from board_attempts
    where student_id=$1 and course_id=$2 and game_type=$3 and state='open'
    limit 1
  `, [input.studentId, input.courseId, input.gameType]) as AttemptRow[]
  return rows[0] ? rowToAttempt(rows[0]) : null
}

/** Bounded worker input. The fixed database deadline, never worker time,
 * remains the terminal timestamp when a finalizer wins the race. */
export async function loadExpiredBoardAttempts(sql: Sql, limit = 20): Promise<BoardAttempt[]> {
  const rows = await sql.query(`
    select ${ATTEMPT_COLUMNS} from board_attempts
    where state='open' and (expires_at <= now() or deadline_at <= now())
    order by least(expires_at, coalesce(deadline_at, expires_at)) asc limit $1
  `, [limit]) as AttemptRow[]
  return rows.map(rowToAttempt).filter((attempt): attempt is BoardAttempt => attempt !== null)
}

export async function loadLatestBoardAttemptProgress(sql: Sql, attempt: BoardAttempt): Promise<BoardAttemptProgressSnapshot | null> {
  if (attempt.currentProgressVersion === 0) return null
  const rows = await sql.query(
    'select snapshot from board_attempt_progress where attempt_id=$1 and version=$2 limit 1',
    [attempt.id, attempt.currentProgressVersion],
  ) as Array<{ snapshot: unknown }>
  const progress = rows[0] ? readBoardAttemptProgressSnapshot(rows[0].snapshot) : null
  return progress?.gameType === attempt.gameType ? progress : null
}

/** Creates a server-owned attempt and its issue/serve markers in one SQL
 * statement. A conflict reads the one open attempt for the authenticated
 * student/course/game, regardless of client session or round, so callers can
 * return that attempt verbatim. An expired open attempt is returned too: the
 * game-specific finalizer must close it before creation is retried. */
export async function createBoardAttempt(sql: Sql, input: {
  studentId: string
  courseId: string
  sessionId: string
  gameType: BoardGameType
  round: number
  boardOrdinal: number
  boardId: string | null
  itemIds: readonly string[]
  scoringSnapshot: BoardAttemptScoringSnapshot
  shuffleSeed?: string | number | null
  mode?: string | null
  lever?: EventLever | null
  difficultyLevel?: number | null
  timeLimit?: number | null
  /** Server-owned scoring cutoff. `timeLimit` alone is metadata for games such as Crossword. */
  deadlineInSeconds?: number | null
  expiresInSeconds?: number
}): Promise<(BoardAttempt & { createdByRequest: boolean }) | null> {
  const snapshot = readBoardAttemptScoringSnapshot(input.scoringSnapshot)
  if (!snapshot || snapshot.gameType !== input.gameType
    || !sameStrings(input.itemIds, snapshotItemIds(snapshot))) return null
  if ((snapshot.gameType === 'connections' || snapshot.gameType === 'crossword')
    && snapshot.boardId !== input.boardId) return null
  if (!Number.isSafeInteger(input.round) || input.round < 1 || input.round > 2_147_483_647
    || !Number.isSafeInteger(input.boardOrdinal) || input.boardOrdinal < 1 || input.boardOrdinal > 2_147_483_647) return null
  const expiresInSeconds = input.expiresInSeconds ?? 30 * 60
  if (!Number.isSafeInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 86_400) return null
  const deadlineInSeconds = input.deadlineInSeconds ?? null
  if (deadlineInSeconds !== null
    && (!Number.isSafeInteger(deadlineInSeconds) || deadlineInSeconds < 1 || deadlineInSeconds > 86_400)) return null

  const id = randomUUID()
  const nonce = randomBytes(16).toString('base64url')
  const inserted = await sql.query(`
    with event_ids as (
      select nextval(pg_get_serial_sequence('events', 'id')) as token_event_id,
             nextval(pg_get_serial_sequence('events', 'id')) as serve_event_id
    ), inserted as (
      insert into board_attempts
        (id, student_id, course_id, session_id, game_type, client_round, board_ordinal, board_id,
         served_item_ids, scoring_snapshot, snapshot_version, shuffle_seed, current_token_nonce,
         anchor_nonce, mode, lever, difficulty_level, time_limit, deadline_at, expires_at,
         token_event_id, serve_event_id)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9::text[],$10::jsonb,1,$11,$12,$12,$13,$14,$15,$16,
              case when $18::int is null then null else now() + make_interval(secs => $18) end,
              now() + make_interval(secs => $17),
              (select token_event_id from event_ids), (select serve_event_id from event_ids))
      on conflict do nothing
      returning *
    ), token_event as (
      insert into events
        (id, session_id, student_id, course_id, event_type, game_type, mode, lever, round, question_id, board_id,
         difficulty_level, time_limit, board_attempt_id, occurred_at)
      select token_event_id, session_id, student_id, course_id, 'board_token_issued', game_type, mode, lever, client_round,
             current_token_nonce, board_id, difficulty_level, time_limit, id, opened_at
      from inserted
      returning id, board_attempt_id
    ), served_event as (
      insert into events
        (id, session_id, student_id, course_id, event_type, game_type, mode, lever, round, question_id,
         board_id, shuffle_seed, adapt_granularity, difficulty_level, time_limit,
         board_attempt_id, occurred_at)
      select i.serve_event_id, i.session_id, i.student_id, i.course_id, 'board_served', i.game_type, i.mode, i.lever,
             i.client_round, i.anchor_nonce, i.board_id, i.shuffle_seed, 'board',
             i.difficulty_level, i.time_limit, i.id, i.opened_at
      from inserted i
      join token_event t on t.board_attempt_id = i.id
      returning id, board_attempt_id
    )
    select i.*
    from inserted i
    join token_event t on t.board_attempt_id = i.id
    join served_event s on s.board_attempt_id = i.id
  `, [
    id, input.studentId, input.courseId, input.sessionId, input.gameType, input.round,
    input.boardOrdinal, input.boardId, [...input.itemIds].sort(), JSON.stringify(snapshot),
    input.shuffleSeed ?? null, nonce, input.mode ?? null, input.lever ?? null,
    input.difficultyLevel ?? null, input.timeLimit ?? null, expiresInSeconds, deadlineInSeconds,
  ]) as AttemptRow[]
  if (inserted[0]) {
    const attempt = rowToAttempt(inserted[0])
    return attempt ? { ...attempt, createdByRequest: true } : null
  }

  const existing = await sql.query(`
    select ${ATTEMPT_COLUMNS}
    from board_attempts
    where student_id=$1 and course_id=$2 and game_type=$3 and state='open'
    limit 1
  `, [input.studentId, input.courseId, input.gameType]) as AttemptRow[]
  const attempt = existing[0] ? rowToAttempt(existing[0]) : null
  return attempt ? { ...attempt, createdByRequest: false } : null
}

/** Reads an attempt only when every server-authoritative token binding matches.
 * Closed attempts remain readable so duplicate terminal requests can return
 * the committed result; mutations must additionally claim state='open'. */
export async function loadBoundBoardAttempt(sql: Sql, binding: BoardAttemptBinding): Promise<BoardAttempt | null> {
  const rows = await sql.query(`
    select ${ATTEMPT_COLUMNS}
    from board_attempts
    where id=$1 and student_id=$2 and course_id=$3 and game_type=$4 and current_token_nonce=$5
      and board_id is not distinct from $6 and served_item_ids=$7::text[]
    limit 1
  `, [binding.attemptId, binding.studentId, binding.courseId, binding.gameType, binding.nonce,
    binding.boardId, [...binding.itemIds].sort()]) as AttemptRow[]
  const attempt = rows[0] ? rowToAttempt(rows[0]) : null
  return attempt && validateBoardAttemptBinding(attempt, binding) ? attempt : null
}

/** Acknowledges one full progress snapshot. The UPDATE is the serialization
 * claim and is referenced by both inserts. Only exactly current+1 can win;
 * an exact retry of an already committed version/snapshot returns that row.
 * Gaps, stale versions, changed retries, forged bindings and expired attempts
 * all return null without writing. */
export async function acknowledgeBoardProgress(sql: Sql, input: BoardAttemptBinding & {
  version: number
  snapshot: BoardAttemptProgressSnapshot
}): Promise<AcknowledgedBoardProgress | null> {
  const snapshot = readBoardAttemptProgressSnapshot(input.snapshot)
  if (!snapshot || snapshot.gameType !== input.gameType || !isFiniteInteger(input.version, 1)) return null
  const attempt = await loadBoundBoardAttempt(sql, input)
  if (!attempt || !validateBoardProgressAgainstAttempt(attempt, snapshot)) return null
  const snapshotJson = JSON.stringify(snapshot)
  const rows = await sql.query(`
    with claimed as (
      update board_attempts
      set current_progress_version=$8, last_activity_at=now()
      where id=$1 and student_id=$2 and course_id=$3 and game_type=$4
        and current_token_nonce=$5 and state='open' and expires_at > now()
        and (deadline_at is null or deadline_at > now())
        and board_id is not distinct from $6 and served_item_ids=$7::text[]
        and current_progress_version=$8-1
        and $9::jsonb ->> 'gameType' = game_type
      returning *
    ), progress_event as (
      insert into events
        (session_id, student_id, course_id, event_type, game_type, mode, lever, round,
         question_id, board_id, adapt_granularity, board_attempt_id, occurred_at)
      select session_id, student_id, course_id, 'board_progress', game_type, mode, lever,
             client_round, current_token_nonce, board_id, 'board', id, now()
      from claimed
      returning id, board_attempt_id, created_at
    ), progress as (
      insert into board_attempt_progress (attempt_id, version, snapshot, event_id, acknowledged_at)
      select c.id, $8, $9::jsonb, e.id, e.created_at
      from claimed c
      join progress_event e on e.board_attempt_id = c.id
      returning version, event_id, acknowledged_at
    ), exact_retry as (
      select p.version, p.event_id, p.acknowledged_at
      from board_attempt_progress p
      join board_attempts a on a.id = p.attempt_id
      where p.attempt_id=$1 and p.version=$8 and p.snapshot=$9::jsonb
        and a.student_id=$2 and a.course_id=$3 and a.game_type=$4 and a.current_token_nonce=$5
        and a.board_id is not distinct from $6 and a.served_item_ids=$7::text[]
        and not exists (select 1 from progress)
    )
    select version, event_id, acknowledged_at, true as inserted from progress
    union all
    select version, event_id, acknowledged_at, false as inserted from exact_retry
    limit 1
  `, [input.attemptId, input.studentId, input.courseId, input.gameType, input.nonce,
    input.boardId, [...input.itemIds].sort(), input.version, snapshotJson]) as Array<{
    version: number
    event_id: string | number
    acknowledged_at: Date | string
    inserted: boolean
  }>
  if (!rows[0]) return null
  const acknowledgedAt = new Date(rows[0].acknowledged_at)
  if (Number.isNaN(acknowledgedAt.getTime())) return null
  return {
    version: rows[0].version,
    eventId: String(rows[0].event_id),
    acknowledgedAt,
    inserted: rows[0].inserted,
  }
}
