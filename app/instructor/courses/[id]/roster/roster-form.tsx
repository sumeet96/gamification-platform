'use client'

import { useFormState, useFormStatus } from 'react-dom'
import { Upload, Trash2 } from 'lucide-react'
import GlassPanel from '@/components/GlassPanel'
import {
  addRosterEntries,
  removeRosterEntry,
  assignMissingRosterSections,
  type AddRosterState,
  type RemoveRosterState,
  type AssignSectionState,
} from './roster-actions'
import type { RosterRejection } from '@/lib/identity/roll-number'

const initialAddState: AddRosterState = { success: false }
const initialRemoveState: RemoveRosterState = { success: false }
const initialAssignState: AssignSectionState = { success: false }

function reasonText(reason: RosterRejection['reason']): string {
  switch (reason) {
    case 'empty':
      return 'empty line'
    case 'too-short':
      return 'too short to be a roll number'
    case 'too-long':
      return 'too long to be a roll number'
    case 'no-digit':
      return 'no digit found — likely a header row'
  }
}

function AddSubmitButton() {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full flex items-center justify-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold py-2.5 px-4 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
    >
      <Upload className="w-4 h-4" />
      {pending ? 'Adding...' : 'Add to Roster'}
    </button>
  )
}

/** Paste target + receipt. There is deliberately no "replace roster" control here --
 *  one mis-paste would orphan every student already claimed. */
export default function RosterForm({ courseId }: { courseId: number }) {
  const [state, formAction] = useFormState(addRosterEntries, initialAddState)

  return (
    <GlassPanel className="p-6">
      <h2 className="text-xl font-bold text-white mb-4">Add Students</h2>
      <p className="text-sm text-slate-400 mb-4">
        Paste one roll number and full name per line, separated by a tab or comma.
        Add each class section separately so timer assignment can be balanced within it.
      </p>

      <form action={formAction} className="space-y-4">
        <input type="hidden" name="courseId" value={courseId} />
        <label className="block text-sm text-slate-300">
          Class section
          <input name="section" maxLength={64} required placeholder="Section A"
            className="mt-2 w-full bg-slate-900/50 border border-slate-700/50 rounded-lg px-4 py-3 text-white" />
        </label>
        <textarea
          name="paste"
          rows={12}
          placeholder={'G25111, Asha Menon\nG25112, Ravi Shah'}
          className="w-full bg-slate-900/50 border border-slate-700/50 rounded-lg px-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/50 outline-none transition-all font-mono text-sm"
          required
        />
        <AddSubmitButton />
      </form>

      {state?.error && (
        <div className="mt-4 p-3 bg-red-500/10 border border-red-500/40 rounded-lg text-sm text-red-300">
          {state.error}
        </div>
      )}

      {state?.success && state.added !== undefined && (
        <div className="mt-4 p-3 bg-emerald-500/10 border border-emerald-500/40 rounded-lg text-sm text-emerald-300 space-y-1">
          <div>
            {state.added} added, {state.alreadyPresent} already on the roster.
          </div>
          {state.duplicatesInPaste && state.duplicatesInPaste.length > 0 && (
            <div>
              Repeated within the paste (added once): {state.duplicatesInPaste.join(', ')}
            </div>
          )}
        </div>
      )}

      {state?.invalid && state.invalid.length > 0 && (
        <div className="mt-4 p-3 bg-amber-500/10 border border-amber-500/40 rounded-lg text-sm text-amber-300">
          <div className="font-semibold mb-2">
            {state.invalid.length} line{state.invalid.length !== 1 ? 's' : ''} could not be read:
          </div>
          <ul className="space-y-1 font-mono text-xs break-all">
            {state.invalid.map((rej, i) => (
              <li key={i}>
                line {rej.line}: {rej.raw || '(blank)'} — {reasonText(rej.reason)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </GlassPanel>
  )
}

/** Fill blank sections without moving a student already drawn into a live
 * timer arm between assignment strata. */
export function AssignMissingSectionsForm({ courseId }: { courseId: number }) {
  const [state, formAction] = useFormState(assignMissingRosterSections, initialAssignState)
  return (
    <GlassPanel className="p-6 mt-6">
      <h2 className="text-xl font-bold text-white mb-3">Fill missing sections</h2>
      <p className="text-sm text-slate-400 mb-4">
        Paste existing roll numbers, one per line. This fills blank sections only.
        Claimed accounts with a timer-arm assignment are skipped.
      </p>
      <form action={formAction} className="space-y-4">
        <input type="hidden" name="courseId" value={courseId} />
        <label className="block text-sm text-slate-300">
          Class section
          <input name="section" maxLength={64} required placeholder="Section A"
            className="mt-2 w-full bg-slate-900/50 border border-slate-700/50 rounded-lg px-4 py-3 text-white" />
        </label>
        <textarea name="paste" rows={8} required placeholder={'G25001\nG25002'}
          className="w-full bg-slate-900/50 border border-slate-700/50 rounded-lg px-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 outline-none transition-all font-mono text-sm" />
        <AssignSectionSubmitButton />
      </form>
      {state?.error && <p className="mt-4 text-sm text-red-300">{state.error}</p>}
      {state?.success && <p className="mt-4 text-sm text-emerald-300">
        {state.assigned} assigned; {state.skipped} already assigned, enrolled in a timer arm, or absent.
        {state.skippedRolls && state.skippedRolls.length > 0 &&
          <span className="block font-mono text-xs mt-1 break-all">{state.skippedRolls.join(', ')}</span>}
      </p>}
    </GlassPanel>
  )
}

function AssignSectionSubmitButton() {
  const { pending } = useFormStatus()
  return <button type="submit" disabled={pending}
    className="w-full bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold py-2.5 px-4 rounded-lg disabled:opacity-50">
    {pending ? 'Assigning...' : 'Fill blank sections'}
  </button>
}

function RemoveSubmitButton() {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      title="Remove from roster"
      className="p-1.5 hover:bg-red-500/20 text-slate-500 hover:text-red-400 rounded transition-colors disabled:opacity-50"
    >
      <Trash2 className="w-4 h-4" />
    </button>
  )
}

/** Single-entry remove control for one unclaimed roster row. There is deliberately no
 *  bulk-remove -- the table only ever offers this per row, and only for unclaimed rows. */
export function RemoveRosterButton({ courseId, rollNumber }: { courseId: number; rollNumber: string }) {
  const [state, formAction] = useFormState(removeRosterEntry, initialRemoveState)

  return (
    <form action={formAction} className="flex items-center justify-end gap-2">
      <input type="hidden" name="courseId" value={courseId} />
      <input type="hidden" name="rollNumber" value={rollNumber} />
      {state?.error && <span className="text-xs text-red-400">{state.error}</span>}
      <RemoveSubmitButton />
    </form>
  )
}
