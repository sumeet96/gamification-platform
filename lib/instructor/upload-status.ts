export type JobState = 'uploading' | 'queued' | 'queued_stale' | 'working' | 'ready' | 'failed' | 'stalled' | 'batch_parked'

export function deriveJobState(
  dbStatus: 'pending' | 'processing' | 'ready' | 'failed',
  createdAtIso: string,
  nowMs: number,
  processingUpdatedAtIso?: string,
  hasSubmittedBatchWork: boolean = false
): JobState {
  const createdMs = new Date(createdAtIso).getTime()
  const elapsedMs = nowMs - createdMs

  if (dbStatus === 'ready') return 'ready'
  if (dbStatus === 'failed') return 'failed'

  if (dbStatus === 'pending') {
    if (elapsedMs >= 60 * 1000) return 'queued_stale'
    return 'queued'
  }

  if (dbStatus === 'processing') {
    // A source with an open ('submitted') generation_work_items row is parked in the
    // provider's batch queue -- the compute function has already returned, so no
    // heartbeat is beating processing_updated_at, and the batch job may legitimately
    // take hours. That is not staleness, so this check must come BEFORE it. Same
    // predicate reprocess-claim.ts's claimSource uses to refuse a restart, so UI and
    // server guard cannot drift apart.
    if (hasSubmittedBatchWork) return 'batch_parked'
    const updatedMs = processingUpdatedAtIso ? new Date(processingUpdatedAtIso).getTime() : createdMs;
    if (nowMs - updatedMs >= 5 * 60 * 1000) return 'stalled'
    return 'working'
  }

  return 'failed' // Fallback
}

export function getJobMessage(state: JobState, itemCount: number = 0, processingMessage?: string | null): string {
  switch (state) {
    case 'uploading':
      return 'Uploading…'
    case 'queued':
      return 'Queued…'
    case 'queued_stale':
      return 'Upload saved, but generation never started. The file is in storage; the processing service didn\'t pick it up.'
    case 'working':
      return processingMessage || 'Generating questions… this usually takes about a minute.'
    case 'ready':
      return itemCount === 0 
        ? '0 questions generated — the deck may be mostly images.' 
        : `${itemCount} questions ready.`
    case 'failed':
      return 'Generation failed. Nothing was saved. If several uploads failed today you may have hit the daily AI limit (~6 decks/day) — try tomorrow.'
    case 'stalled':
      return 'Still generating after 5 minutes. Usually the daily AI limit (~6 decks/day). Nothing is lost — the file is uploaded.'
    case 'batch_parked':
      return 'Queued with the AI provider for batch processing. This can take a few hours — nothing is lost, and the results are collected automatically.'
    default:
      return ''
  }
}

export function isJobTerminal(state: JobState): boolean {
  return state === 'ready' || state === 'failed' || state === 'stalled' || state === 'queued_stale'
}

// --- Games (board-building) pipeline stage --------------------------------
//
// A second stage, tracked on sources.games_status/games_built_at (db/028),
// separate from the content-generation state above. null means "never
// attempted" -- the 9 pilot sources that predate this stage, and any source
// whose build was never triggered, read this way permanently; that must
// count as terminal (see isPipelineTerminal) or the dashboard would poll
// forever waiting for a stage nobody asked to run.

export type GamesState =
  | 'not_attempted'
  | 'building'
  | 'games_ready'
  | 'games_partial'
  | 'games_failed'
  | 'games_stalled'
  | 'games_stalled'

// gamesBuiltAt doubles as "last transitioned at" for staleness purposes: the
// worker stamps it when it claims the row (games_status -> 'building'), not
// only on success, so a currently-building row does carry a timestamp to
// measure elapsed time against -- mirroring how deriveJobState above uses
// sources.created_at (set once, at insert, not re-stamped per transition)
// as its single reference point. If a 'building' row somehow has no
// timestamp yet, this treats it as not-yet-stale rather than guessing.
export function deriveGamesState(
  gamesStatus: 'pending' | 'building' | 'ready' | 'partial' | 'failed' | null | undefined,
  gamesBuiltAt: string | null | undefined,
  nowMs: number
): GamesState {
  if (gamesStatus === null || gamesStatus === undefined) return 'not_attempted'
  if (gamesStatus === 'ready') return 'games_ready'
  if (gamesStatus === 'partial') return 'games_partial'
  if (gamesStatus === 'failed') return 'games_failed'

  // 'pending' shares 'building's staleness branch (review fix, HIGH 1b): the content-processor
  // stamps games_built_at when it writes 'pending', right before the self-trigger fetch that hands
  // the row off to a /boards worker. If that fetch never lands or the worker dies before its own
  // claim UPDATE runs, the row was stuck at 'pending' forever -- never stalled, never terminal,
  // because only literal 'building' reached this branch. Folding 'pending' in here means a dead
  // self-trigger surfaces as games_stalled after 10 minutes exactly like a dead worker does.
  if (gamesStatus === 'building' || gamesStatus === 'pending') {
    if (gamesBuiltAt) {
      const startedMs = new Date(gamesBuiltAt).getTime()
      const elapsedMs = nowMs - startedMs
      if (elapsedMs >= 10 * 60 * 1000) return 'games_stalled'
    }
    return 'building'
  }

  // Defensive fallback -- every value sources_games_status_check admits is handled above.
  return 'building'
}

// games_report is jsonb written by a separate process (the Neon compute function's buildBoards) and
// rendered here, so its shape is untrusted -- a missing report, a missing/unshaped `connections` key,
// or a non-string `detail` must all resolve to null rather than crash the page or render "undefined".
// Only 'snapshot-missing' and 'draft-error' (connections-draft-failure.mjs) mean drafting never got
// to run and have a detail worth surfacing; 'no-groups' and 'committed' don't carry one.
export function getConnectionsIssueDetail(gamesReport: unknown): string | null {
  if (!gamesReport || typeof gamesReport !== 'object') return null
  const connections = (gamesReport as Record<string, unknown>).connections
  if (!connections || typeof connections !== 'object') return null
  const status = (connections as Record<string, unknown>).status
  const detail = (connections as Record<string, unknown>).detail
  if ((status === 'snapshot-missing' || status === 'draft-error') && typeof detail === 'string') {
    return detail
  }
  return null
}

// connectionsDrafted (review fix, MED :501-503): the crossword stage commits a playable board, but
// the Connections stage only ever proposes DRAFT groups -- turning them into a playable board is a
// separate instructor step (the review queue), so 'games_ready' must never read as "everything is
// playable." Callers pass the drafted-group count straight from sources.games_report.connections's
// `drafted` field (buildConnectionsStage in neon-functions/content-processor.ts); default 0 keeps
// every other call site (and every other state) working unchanged.
// connectionsIssueDetail: games_report.connections.detail, passed through ONLY when
// games_report.connections.status is 'snapshot-missing' or 'draft-error' -- an infra failure that
// stopped drafting from running at all, distinct from drafting running and genuinely finding
// nothing ('no-groups', which has no detail to show). Without this, an instructor saw only the
// generic message below and went hunting their own corpus for a problem that was actually a missing
// S3 object (confirmed live 7 Sep 2026, HANDOFF.md -- connections-draft-failure.mjs). The caller is
// responsible for the status check; this function just appends whatever detail it's handed.
export function getGamesMessage(state: GamesState, connectionsDrafted: number = 0, connectionsIssueDetail?: string | null): string {
  const base = (() => {
    switch (state) {
      case 'not_attempted':
        return ''
      case 'building':
        return 'Building game boards…'
      case 'games_ready':
        return connectionsDrafted > 0
          ? `Crossword ready. ${connectionsDrafted} Connections group${connectionsDrafted === 1 ? '' : 's'} drafted and awaiting selection -- not yet playable.`
          : 'Crossword ready.'
      case 'games_partial':
        return 'Some game boards built; others could not be generated from this material.'
      case 'games_failed':
        return 'Building game boards failed. Content questions are unaffected.'
      case 'games_stalled':
        return 'Still building game boards after 10 minutes. Nothing is lost -- content questions are unaffected.'
      case 'games_stalled':
        return 'Still building game boards after 10 minutes. Nothing is lost -- content questions are unaffected.'
      default:
        return ''
    }
  })()
  return base && connectionsIssueDetail ? `${base} Connections: ${connectionsIssueDetail}` : base
}

export function isPipelineTerminal(jobState: JobState, gamesState: GamesState): boolean {
  return (
    isJobTerminal(jobState) &&
    (gamesState === 'not_attempted' ||
      gamesState === 'games_ready' ||
      gamesState === 'games_partial' ||
      gamesState === 'games_failed' ||
      gamesState === 'games_stalled')
  )
}
