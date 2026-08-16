export type JobState = 'uploading' | 'queued' | 'queued_stale' | 'working' | 'ready' | 'failed' | 'stalled'

export function deriveJobState(
  dbStatus: 'pending' | 'processing' | 'ready' | 'failed',
  createdAtIso: string,
  nowMs: number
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
    if (elapsedMs >= 5 * 60 * 1000) return 'stalled'
    return 'working'
  }

  return 'failed' // Fallback
}

export function getJobMessage(state: JobState, itemCount: number = 0): string {
  switch (state) {
    case 'uploading':
      return 'Uploading…'
    case 'queued':
      return 'Queued…'
    case 'queued_stale':
      return 'Upload saved, but generation never started. The file is in storage; the processing service didn\'t pick it up.'
    case 'working':
      return 'Generating questions… this usually takes about a minute.'
    case 'ready':
      return itemCount === 0 
        ? '0 questions generated — the deck may be mostly images.' 
        : `${itemCount} questions ready.`
    case 'failed':
      return 'Generation failed. Nothing was saved. If several uploads failed today you may have hit the daily AI limit (~6 decks/day) — try tomorrow.'
    case 'stalled':
      return 'Still generating after 5 minutes. Usually the daily AI limit (~6 decks/day). Nothing is lost — the file is uploaded.'
    default:
      return ''
  }
}

export function isJobTerminal(state: JobState): boolean {
  return state === 'ready' || state === 'failed' || state === 'stalled' || state === 'queued_stale'
}
