'use client'

import { useState, useRef, useEffect } from 'react'
import { Upload, FileText, Loader2, X, CheckCircle2, AlertCircle } from 'lucide-react'
import { createUploadSession, confirmUpload } from './upload-actions'
import { getSourceStatuses } from './status-actions'
import { restartProcessing } from './reprocess-actions'
import { runSweep } from './sweep-actions'
import {
  JobState,
  deriveJobState,
  getJobMessage,
  isJobTerminal,
  GamesState,
  deriveGamesState,
  getGamesMessage,
  getConnectionsIssueDetail,
  isPipelineTerminal,
} from '@/lib/instructor/upload-status'
import Link from 'next/link'

// Exported so page.tsx (the server component that renders this) can type the seed list it builds
// from a plain DB read -- see the `initialJobs` prop below.
export type TrackedJob = {
  fileName: string
  sourceId: string | null
  state: JobState
  itemCount: number
  processingMessage?: string | null
  processingUpdatedAt?: string | null
  hasSubmittedBatchWork?: boolean
  // 'not_attempted' until the first status poll returns a games_status --
  // that read is correct for a job that hasn't even started uploading yet
  // (there is no source row to have a games_status), and deriveGamesState
  // maps a genuinely-never-triggered source to the same value, so this is
  // never a lie, just sometimes provisional.
  gamesState: GamesState
  connectionsDrafted: number
  // games_report.connections.detail, only when its status is 'snapshot-missing' or 'draft-error' --
  // see getConnectionsIssueDetail's doc comment. Optional/undefined is the same as null here (a job
  // seeded before this field existed, or one with nothing to show).
  connectionsIssueDetail?: string | null
}

export default function PdfUploader({ courseId, courseJoinCode, initialJobs }: { courseId: number, courseJoinCode: string, initialJobs?: TrackedJob[] }) {
  const [stagedFiles, setStagedFiles] = useState<File[]>([])
  const [isUploading, setIsUploading] = useState(false)
  const [progress, setProgress] = useState(0)
  const [sourceKind, setSourceKind] = useState<'pdf'|'docx'|'pptx'|'vault_snapshot'>('pdf')
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Seeded from the server (page.tsx) with any source still mid-pipeline when the page loaded --
  // without this, the tracker starts empty on every reload and the "Run sweep now" button (which
  // only renders while a tracked job is batch_parked) has no way to ever come back for a batch
  // parked in a previous browser session (review HIGH 1).
  const [jobs, setJobs] = useState<TrackedJob[]>(initialJobs ?? [])
  const resetTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  // Restart-processing UI state, keyed by sourceId. Separate from `jobs` because it tracks the
  // restart CALL itself (in flight / its outcome), not the source's derived pipeline state --
  // `alreadyRunning` in particular is not a job state, it's a note about why the click did nothing.
  const [restarting, setRestarting] = useState<Record<string, boolean>>({})
  const [restartNotice, setRestartNotice] = useState<Record<string, string>>({})

  // "Run sweep now" state -- course-level, not keyed by sourceId like restarting/restartNotice
  // above, because /sweep itself takes no source id: one click reconciles every open batch job for
  // this instructor's whole account (sweep-actions.ts), not just the sources tracked on this page.
  const [sweeping, setSweeping] = useState(false)
  // `isError` drives the styling below -- distinct colour from a clean success, same pattern the
  // job list already uses for 'failed'/'queued_stale' (text-red-400 vs text-slate-400).
  const [sweepNotice, setSweepNotice] = useState<{ text: string; isError: boolean } | null>(null)
  // Set only after a timed-out sweep (res.timedOut from sweep-actions.ts). `sweeping` itself already
  // goes false once the fetch settles -- this is a SEPARATE lock so the button stays disabled a
  // while longer instead of re-enabling the instant the outbound fetch gives up. Without it, an
  // aborted-but-still-running sweep on the server looked "finished" to the button and an impatient
  // instructor could stack sweeps against it (review issue 2).
  const [sweepCooldown, setSweepCooldown] = useState(false)
  const sweepCooldownRef = useRef<NodeJS.Timeout | null>(null)
  // 60s: the same backoff this file already uses for polling a batch_parked job (see pollIntervalMs
  // below) -- long enough that a sweep which was merely slow, not stuck, has a real chance to land
  // server-side before the button opens back up.
  const SWEEP_TIMEOUT_COOLDOWN_MS = 60000

  // B2/B3 Polling logic
  useEffect(() => {
    let timeoutId: NodeJS.Timeout
    let mounted = true
    let currentReq: Promise<any> | null = null

    // Computed once per effect run (from the same `jobs` this effect already depends on), not
    // recomputed inside poll() -- jobs can't change mid-effect; only a setJobs call re-runs this
    // whole effect with a fresh `jobs` closure, which is what already drives the polling loop (see
    // the comment at the setJobs call below).
    const activeJobs = jobs.filter(j => j.sourceId && !isPipelineTerminal(j.state, j.gamesState))
    // Back off to 60s once EVERY active job is batch_parked -- a park can legitimately run for
    // hours, and polling it every 5s was ~720 Neon round-trips/hour (each carrying the
    // hasSubmittedBatchWork exists subquery) just to keep finding nothing new (review MED 2). Any
    // other non-terminal state keeps the fast interval: those resolve in seconds to minutes and the
    // instructor is likely still watching.
    const pollIntervalMs = activeJobs.length > 0 && activeJobs.every(j => j.state === 'batch_parked')
      ? 60000
      : 5000

    const poll = async () => {
      if (!mounted || document.hidden) return
      if (activeJobs.length === 0) return

      const sourceIds = activeJobs.map(j => j.sourceId!)
      const req = getSourceStatuses(courseId, sourceIds)
      currentReq = req
      const res = await req
      
      // Cancelled guard on late responses
      if (!mounted || currentReq !== req) return

      if (res.success && res.sources) {
        // setJobs always returns a new array, so this effect re-runs and
        // schedules the next tick. That IS the polling loop.
        setJobs(prev => prev.map(job => {
          if (!job.sourceId) return job
          const updated = res.sources!.find(s => s.sourceId === job.sourceId)
          if (!updated) return job

          const newState = deriveJobState(updated.dbStatus as any, updated.createdAt, Date.now(), updated.processingUpdatedAt, updated.hasSubmittedBatchWork)
          const newGamesState = deriveGamesState(updated.gamesStatus as any, updated.gamesBuiltAt, Date.now())
          const drafted = updated.gamesReport?.connections?.drafted ?? 0
          return { ...job, state: newState, itemCount: updated.itemCount || 0, gamesState: newGamesState, connectionsDrafted: drafted, connectionsIssueDetail: getConnectionsIssueDetail(updated.gamesReport), processingMessage: updated.processingMessage, processingUpdatedAt: updated.processingUpdatedAt, hasSubmittedBatchWork: updated.hasSubmittedBatchWork }
        }))
      } else if (mounted) {
        // A failed request must reschedule explicitly. Rescheduling only
        // happened as a side effect of setJobs changing identity, so a single
        // transient failure -- a dropped connection, or the intermittent Neon
        // DNS failure this project already sees -- left `jobs` untouched, the
        // effect never re-ran, and polling stopped dead for the rest of the
        // session with the row frozen on "Generating questions…" and nothing
        // surfaced to the instructor.
        timeoutId = setTimeout(poll, pollIntervalMs)
      }
    }

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        clearTimeout(timeoutId)
        poll()
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)

    if (activeJobs.length > 0) {
      timeoutId = setTimeout(poll, pollIntervalMs)
    }

    return () => {
      mounted = false
      currentReq = null
      clearTimeout(timeoutId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [jobs, courseId])

  useEffect(() => {
    return () => {
      if (resetTimeoutRef.current) clearTimeout(resetTimeoutRef.current)
      if (sweepCooldownRef.current) clearTimeout(sweepCooldownRef.current)
    }
  }, [])

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    if (files.length === 0) return
    
    // Check against current sourceKind
    const validFiles = files.filter(f => {
      if (sourceKind === 'pdf') return f.type === 'application/pdf'
      if (sourceKind === 'vault_snapshot') return f.type === 'application/zip' || f.name.endsWith('.zip')
      return true // TODO docx/pptx
    })
    
    if (validFiles.length !== files.length) {
      alert(`Only files matching the selected type (${sourceKind}) are allowed.`)
    }

    setStagedFiles(prev => {
      const newFiles = [...prev]
      for (const f of validFiles) {
        if (!newFiles.some(existing => existing.name === f.name)) {
          newFiles.push(f)
        }
      }
      return newFiles
    })
    
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const removeFile = (index: number) => {
    setStagedFiles(prev => prev.filter((_, i) => i !== index))
  }

  // Shared by forceCheck (one source) and handleSweep's post-sweep refresh (every tracked source)
  // -- getSourceStatuses already accepts a sourceIds[] array, so a multi-source refresh is one round
  // trip, not N (review LOW 4).
  const forceCheckMany = async (sourceIds: string[]) => {
    if (sourceIds.length === 0) return
    const res = await getSourceStatuses(courseId, sourceIds)
    if (res.success && res.sources) {
      setJobs(prev => prev.map(job => {
        if (!job.sourceId || !sourceIds.includes(job.sourceId)) return job
        const updated = res.sources!.find(s => s.sourceId === job.sourceId)
        if (!updated) return job
        return {
          ...job,
          // Same fourth argument as the poll loop above (:80) -- omitting it made
          // deriveJobState fall back to createdAt, deriving 'stalled' for any healthy
          // source created more than 5 minutes ago and revealing a Restart button that
          // then correctly refused the claim ("Already running", defect 4).
          state: deriveJobState(updated.dbStatus as any, updated.createdAt, Date.now(), updated.processingUpdatedAt, updated.hasSubmittedBatchWork),
          itemCount: updated.itemCount || 0,
          gamesState: deriveGamesState(updated.gamesStatus as any, updated.gamesBuiltAt, Date.now()),
          connectionsDrafted: updated.gamesReport?.connections?.drafted ?? 0,
          connectionsIssueDetail: getConnectionsIssueDetail(updated.gamesReport),
          hasSubmittedBatchWork: updated.hasSubmittedBatchWork
        }
      }))
    }
  }

  const forceCheck = (sourceId: string) => forceCheckMany([sourceId])

  // "Restart processing" -- restartProcessing (reprocess-actions.ts) reclaims a 'failed' or
  // stalled-'processing' source and re-triggers /process. On success, optimistically flip the job
  // out of its terminal state so the poll loop above (which only polls jobs that are NOT
  // isPipelineTerminal) picks it back up instead of sitting frozen until the instructor reloads.
  const handleRestart = async (sourceId: string) => {
    setRestarting(prev => ({ ...prev, [sourceId]: true }))
    setRestartNotice(prev => {
      const next = { ...prev }
      delete next[sourceId]
      return next
    })
    try {
      const res = await restartProcessing(sourceId, courseId)
      if (res.success) {
        setJobs(prev => prev.map(j => j.sourceId === sourceId
          ? { ...j, state: 'working', processingMessage: 'Resuming...' }
          : j))
      } else if ('notYetClaimable' in res && res.notYetClaimable) {
        // Distinct from 'alreadyRunning' below on purpose (defect 3/review fix): this source is
        // NOT running -- it's a fresh pending upload the claim guard won't touch for another few
        // minutes. Telling the instructor to "leave it be" here would be the opposite of true.
        setRestartNotice(prev => ({ ...prev, [sourceId]: 'Not old enough to restart yet — try again in a few minutes.' }))
      } else if ('alreadyRunning' in res && res.alreadyRunning) {
        setRestartNotice(prev => ({ ...prev, [sourceId]: 'Already running — leave it be.' }))
      } else {
        setRestartNotice(prev => ({ ...prev, [sourceId]: res.error || 'Restart failed.' }))
      }
    } finally {
      setRestarting(prev => ({ ...prev, [sourceId]: false }))
    }
  }

  // "Run sweep now" -- the in-app manual fallback for POST /sweep (sweep-actions.ts's runSweep).
  // Shown only while at least one tracked job is 'batch_parked' (see the JSX below): every other
  // job state is unaffected by a sweep, since it only reconciles submitted batch work items. After
  // a successful call, force-check every source with a sourceId through the SAME forceCheck path
  // the "Check again" button already uses, rather than inventing a second refresh mechanism -- a
  // source the sweep just finalised then flips to 'ready' without a manual reload.
  const handleSweep = async () => {
    setSweeping(true)
    setSweepNotice(null)
    try {
      const res = await runSweep(courseId)
      if (res.success) {
        const ingestedPart = res.itemsIngested > 0
          ? `${res.itemsIngested} item${res.itemsIngested === 1 ? '' : 's'} ingested`
          : 'nothing new yet'
        // Surfaced, not swallowed (review LOW 3): a sweep whose provider batch job expired can
        // ingest some items and still fail others in the same pass -- reporting only jobsChecked
        // and itemsIngested read as unconditional success even when work was lost. Only a COUNT of
        // errors, never the error text itself: /sweep is global, so that text can name another
        // instructor's job (review HIGH 1) -- the full detail lands in the server log instead
        // (sweep-actions.ts).
        const failedPart = res.itemsFailed > 0
          ? ` -- ${res.itemsFailed} item${res.itemsFailed === 1 ? '' : 's'} failed` +
            (res.errorCount > 0 ? ` (${res.errorCount} error${res.errorCount === 1 ? '' : 's'} logged server-side)` : '')
          : ''
        // "across the whole system", not "your results": jobsChecked/itemsIngested/itemsFailed
        // reconcile every open batch job for every instructor, not just this course's (review HIGH
        // 1's second half) -- sweep-actions.ts has no per-instructor breakdown to scope this to.
        setSweepNotice({
          text: `Checked ${res.jobsChecked} job${res.jobsChecked === 1 ? '' : 's'} across the whole system (not just this course) -- ${ingestedPart}.${failedPart}`,
          isError: res.itemsFailed > 0,
        })
        await forceCheckMany(jobs.filter(j => j.sourceId).map(j => j.sourceId!))
      } else if (res.timedOut) {
        // The outbound fetch gave up; the sweep itself is still running server-side (sweep-actions
        // .ts's comment on SweepResult). Do not present this as a finished, safely-retriable
        // operation -- lock the button for a cooldown instead of letting `finally` below re-enable
        // it immediately (review issue 2).
        setSweepNotice({
          text: 'Sweep is taking longer than expected -- it is likely still running on the server. Please wait before trying again.',
          isError: true,
        })
        setSweepCooldown(true)
        if (sweepCooldownRef.current) clearTimeout(sweepCooldownRef.current)
        sweepCooldownRef.current = setTimeout(() => setSweepCooldown(false), SWEEP_TIMEOUT_COOLDOWN_MS)
      } else {
        setSweepNotice({ text: res.error || 'Sweep failed.', isError: true })
      }
    } finally {
      setSweeping(false)
    }
  }

  const handleUploadSubmit = async () => {
    if (stagedFiles.length === 0) return

    try {
      setIsUploading(true)
      setProgress(5)

      for (let i = 0; i < stagedFiles.length; i++) {
        const file = stagedFiles[i]
        
        // Mark as uploading in jobs list
        setJobs(prev => {
          const existing = prev.find(j => j.fileName === file.name)
          if (existing) {
            return prev.map(j => j.fileName === file.name ? { ...j, state: 'uploading', sourceId: null, gamesState: 'not_attempted', connectionsDrafted: 0 } : j)
          }
          return [...prev, { fileName: file.name, sourceId: null, state: 'uploading', itemCount: 0, gamesState: 'not_attempted', connectionsDrafted: 0 }]
        })
        
        try {
          const titleWithoutExt = file.name.replace(/\.[^/.]+$/, "")
          const { sourceId, uploadUrl } = await createUploadSession(
            courseId, 
            courseJoinCode, 
            file.name, 
            titleWithoutExt,
            sourceKind
          )
          
          const uploadRes = await fetch(uploadUrl, {
            method: 'PUT',
            body: file,
            headers: {
              'Content-Type': sourceKind === 'vault_snapshot' ? 'application/zip' : 'application/pdf',
            },
          })

          if (!uploadRes.ok) {
            throw new Error(`Failed to upload ${file.name}`)
          }

          await confirmUpload(sourceId, courseId)
          
          setJobs(prev => prev.map(j => j.fileName === file.name ? { ...j, sourceId, state: 'queued' } : j))
          
          // Remove from stagedFiles on success
          setStagedFiles(prev => prev.filter(f => f.name !== file.name))
        } catch (err) {
          setJobs(prev => prev.map(j => j.fileName === file.name ? { ...j, state: 'failed' } : j))
        }

        const currentProgress = 5 + Math.floor(((i + 1) / stagedFiles.length) * 95)
        setProgress(currentProgress)
      }
      
    } catch (err) {
      console.error(err)
      alert('An error occurred during upload. Please try again.')
    } finally {
      resetTimeoutRef.current = setTimeout(() => {
        setIsUploading(false)
        setProgress(0)
      }, 1000)
    }
  }

  const getAcceptType = () => {
    switch (sourceKind) {
      case 'vault_snapshot': return '.zip,application/zip'
      default: return '.pdf,application/pdf'
    }
  }

  return (
    <div className="relative w-full flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <label className="text-sm font-semibold text-slate-300">Source Type</label>
        <select 
          value={sourceKind} 
          onChange={e => {
            setSourceKind(e.target.value as any)
            setStagedFiles([]) // clear staged files on type change
          }}
          disabled={isUploading || stagedFiles.length > 0}
          className="bg-slate-900 border border-slate-700 text-slate-200 text-sm rounded-lg focus:ring-emerald-500 focus:border-emerald-500 block w-full p-2.5"
        >
          <option value="pdf">PDF Lecture Deck</option>
          <option value="vault_snapshot">Obsidian Vault Snapshot (.zip)</option>
        </select>
      </div>

      <input 
        type="file" 
        multiple
        accept={getAcceptType()} 
        className="hidden" 
        ref={fileInputRef}
        onChange={handleFileSelect}
        disabled={isUploading}
      />
      
      <button
        onClick={() => fileInputRef.current?.click()}
        disabled={isUploading}
        className={`w-full flex flex-col items-center justify-center gap-3 p-6 border-2 border-dashed rounded-xl transition-all duration-300
          ${isUploading 
            ? 'border-emerald-500/50 bg-emerald-500/5 text-emerald-400 cursor-wait' 
            : 'border-slate-700/50 text-slate-400 bg-slate-900/50 hover:border-emerald-500/30 hover:text-emerald-400 hover:bg-emerald-500/5 cursor-pointer'
          }
        `}
      >
        <FileText className="w-8 h-8" />
        <div className="flex flex-col items-center gap-1">
          <span className="font-semibold text-sm">Select Files</span>
          <span className="text-xs opacity-60">Click to browse or drag and drop</span>
        </div>
      </button>

      {/* Staged Files List */}
      {stagedFiles.length > 0 && (
        <div className="flex flex-col gap-2 bg-slate-900/40 p-4 rounded-xl border border-slate-800">
          <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">Staged for Upload</h4>
          <div className="flex flex-col gap-2 max-h-[200px] overflow-y-auto pr-2">
            {stagedFiles.map((file, i) => (
              <div key={i} className="flex items-center justify-between bg-slate-800/50 p-2 rounded-lg text-sm border border-slate-700/50">
                <div className="flex items-center gap-3 overflow-hidden">
                  <FileText className="w-4 h-4 text-emerald-500 flex-shrink-0" />
                  <span className="truncate text-slate-300">{file.name}</span>
                </div>
                {!isUploading && (
                  <button 
                    onClick={() => removeFile(i)}
                    className="p-1 hover:bg-red-500/20 text-slate-500 hover:text-red-400 rounded transition-colors ml-2"
                    title="Remove file"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>

          {isUploading ? (
            <div className="mt-4 flex flex-col gap-2">
              <div className="flex justify-between text-xs font-semibold text-emerald-400">
                <span>Uploading...</span>
                <span>{progress}%</span>
              </div>
              <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                <div 
                  className="h-full bg-emerald-500 transition-all duration-300 ease-out"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          ) : (
            <button
              onClick={handleUploadSubmit}
              className="mt-4 flex items-center justify-center gap-2 w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-lg transition-colors shadow-lg shadow-emerald-900/20"
            >
              <Upload className="w-4 h-4" />
              Submit {stagedFiles.length} File{stagedFiles.length !== 1 ? 's' : ''}
            </button>
          )}
        </div>
      )}

      {/* Jobs Tracker */}
      {jobs.length > 0 && (
        <div className="flex flex-col gap-3 mt-4">
          <div className="flex items-center justify-between mb-1 gap-2">
            <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Upload Jobs</h4>
            {/* Shown only while something is actually parked -- every other job state is
                unaffected by a sweep (it only reconciles submitted batch work items), so surfacing
                this unconditionally would offer a control that does nothing most of the time. */}
            {jobs.some(j => j.state === 'batch_parked') && (
              <button
                onClick={handleSweep}
                disabled={sweeping}
                className="shrink-0 flex items-center gap-1.5 text-blue-400 hover:underline hover:text-blue-300 text-xs font-semibold transition-colors disabled:opacity-50"
              >
                {sweeping && <Loader2 className="w-3 h-3 animate-spin" />}
                {sweeping ? 'Sweeping…' : 'Run sweep now'}
              </button>
            )}
          </div>
          {sweepNotice && (
            <span className={`text-xs -mt-2 ${sweepNotice.isError ? 'text-red-400' : 'text-slate-400'}`}>
              {sweepNotice.text}
            </span>
          )}
          {jobs.map((job, i) => (
            <div key={i} className="flex flex-col p-4 bg-slate-900/60 rounded-xl border border-slate-700/50 shadow-inner">
              <div className="flex justify-between items-center mb-3">
                <span className="font-semibold text-slate-200 truncate pr-4">{job.fileName}</span>
                {job.state === 'ready' && job.sourceId && (
                  <Link href={`/instructor/courses/${courseId}?source=${job.sourceId}`} className="shrink-0 text-emerald-400 font-bold text-sm hover:underline hover:text-emerald-300 transition-colors">
                    Move to approvals →
                  </Link>
                )}
                {(job.state === 'failed' || job.state === 'queued_stale') && stagedFiles.some(f => f.name === job.fileName) && (
                  <button onClick={handleUploadSubmit} disabled={isUploading} className="shrink-0 text-blue-400 hover:underline hover:text-blue-300 text-sm font-semibold transition-colors disabled:opacity-50">
                    Try again
                  </button>
                )}
                {job.state === 'stalled' && job.sourceId && (
                  <button onClick={() => forceCheck(job.sourceId!)} className="shrink-0 text-blue-400 hover:underline hover:text-blue-300 text-sm font-semibold transition-colors">
                    Check again
                  </button>
                )}
              </div>
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-2.5 text-sm">
                    {!isJobTerminal(job.state) && <Loader2 className="w-4 h-4 animate-spin text-emerald-400 shrink-0" />}
                    {job.state === 'failed' && <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />}
                    {job.state === 'ready' && <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />}
                    <span className={job.state === 'failed' || job.state === 'queued_stale' ? 'text-red-400' : 'text-slate-400'}>
                      {getJobMessage(job.state, job.itemCount, job.processingMessage)}
                    </span>
                  </div>
                  {/* Server-side restart, distinct from "Try again" above -- "Try again" only ever
                      works while the failed file is still sitting in stagedFiles (an in-browser
                      upload failure that never reached confirmUpload), which is not true for a
                      backend failure or a stalled run: by then the file has already been removed
                      from stagedFiles. restartProcessing (reprocess-actions.ts) is the one path
                      that can recover those. queued_stale included (defect 3): confirmUpload can
                      throw after the S3 PUT and leave the row 'pending' forever with no claimant
                      otherwise -- reprocess-claim.ts's claimSource only accepts a 'pending' row
                      once it is genuinely old, so a freshly-created upload's own initial /process
                      trigger can't be stolen out from under it. */}
                  {(job.state === 'failed' || job.state === 'stalled' || job.state === 'queued_stale') && job.sourceId && (
                    <div className="flex items-center gap-2.5 text-sm">
                      <button
                        onClick={() => handleRestart(job.sourceId!)}
                        disabled={!!restarting[job.sourceId]}
                        className="text-blue-400 hover:underline hover:text-blue-300 font-semibold transition-colors disabled:opacity-50"
                      >
                        {restarting[job.sourceId] ? 'Restarting…' : 'Restart processing'}
                      </button>
                      {restartNotice[job.sourceId] && (
                        <span className="text-slate-400">{restartNotice[job.sourceId]}</span>
                      )}
                    </div>
                  )}
                </div>
              {/* Second pipeline stage (board building) -- a separate line, not folded into the
                  message above, because the two stages can disagree: content can be 'ready' while
                  games is still 'building', or games can be 'games_failed' while content questions
                  are fine. getGamesMessage returns '' for 'not_attempted', so this line simply
                  doesn't render until a build has actually been triggered. */}
              {getGamesMessage(job.gamesState, job.connectionsDrafted, job.connectionsIssueDetail) && (
                <div className="flex items-center gap-2.5 text-sm mt-1.5">
                  {job.gamesState === 'building' && <Loader2 className="w-4 h-4 animate-spin text-emerald-400 shrink-0" />}
                  {(job.gamesState === 'games_failed' || job.gamesState === 'games_stalled') && <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />}
                  {(job.gamesState === 'games_ready' || job.gamesState === 'games_partial') && <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />}
                  <span className={job.gamesState === 'games_failed' || job.gamesState === 'games_stalled' ? 'text-red-400' : 'text-slate-400'}>
                    {getGamesMessage(job.gamesState, job.connectionsDrafted, job.connectionsIssueDetail)}
                  </span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
