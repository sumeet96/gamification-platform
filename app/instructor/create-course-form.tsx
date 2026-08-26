'use client'

import { useState, useActionState } from 'react'
import { useFormStatus } from 'react-dom'
import { createCourse } from './actions'
import { Plus, Users, KeyRound } from 'lucide-react'
import GlassPanel from '@/components/GlassPanel'

function SubmitButton() {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full flex items-center justify-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold py-2.5 px-4 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
    >
      <Plus className="w-5 h-5" />
      {pending ? 'Creating...' : 'Create Course'}
    </button>
  )
}

export default function CreateCourseForm() {
  const [state, formAction] = useActionState(createCourse, null)
  const [isOpen, setIsOpen] = useState(false)

  if (!isOpen) {
    return (
      <button
        onClick={() => setIsOpen(true)}
        className="w-full h-full flex flex-col items-center justify-center gap-3 p-8 border-2 border-dashed border-slate-700/50 rounded-2xl text-slate-400 hover:text-emerald-400 hover:border-emerald-500/30 hover:bg-emerald-500/5 transition-all duration-300 min-h-[200px]"
      >
        <Plus className="w-8 h-8" />
        <span className="font-semibold">Create New Course</span>
      </button>
    )
  }

  return (
    <GlassPanel className="p-6 h-full flex flex-col justify-between">
      <div>
        <div className="flex justify-between items-center mb-6">
          <h3 className="font-bold text-white text-lg">New Course</h3>
          <button
            onClick={() => setIsOpen(false)}
            className="text-slate-400 hover:text-white transition-colors text-sm"
          >
            Cancel
          </button>
        </div>

        <form action={formAction} className="space-y-4">
          {state?.error && (
            <div className="p-3 bg-red-500/10 border border-red-500/40 rounded-lg text-sm text-red-300">
              {state.error}
            </div>
          )}
          {state?.success && (
            <div className="p-3 bg-emerald-500/10 border border-emerald-500/40 rounded-lg text-sm text-emerald-300">
              Course created successfully!
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
              Course Name
            </label>
            <div className="relative">
              <Users className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <input
                type="text"
                name="name"
                placeholder="e.g. Digital Transformation 101"
                className="w-full bg-slate-900/50 border border-slate-700/50 rounded-lg pl-10 pr-4 py-2.5 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/50 outline-none transition-all"
                required
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
              Join Code
            </label>
            <div className="relative">
              <KeyRound className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <input
                type="text"
                name="joinCode"
                placeholder="e.g. DT-2026"
                className="w-full bg-slate-900/50 border border-slate-700/50 rounded-lg pl-10 pr-4 py-2.5 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/50 outline-none transition-all uppercase"
                required
              />
            </div>
            <p className="text-xs text-slate-500 mt-2">
              Students will use this code to join your class.
            </p>
          </div>

          <div className="pt-2">
            <SubmitButton />
          </div>
        </form>
      </div>
    </GlassPanel>
  )
}
