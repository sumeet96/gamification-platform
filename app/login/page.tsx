'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Mail, Lock, ArrowRight, Info } from 'lucide-react'
import { useGame } from '@/lib/game/game-context'

export default function Login() {
  const router = useRouter()
  const { resetSession } = useGame()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setIsLoading(true)

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) {
        setError(data.error || 'Invalid email or password.')
        setIsLoading(false)
        return
      }
      // Fresh session on every successful login, even re-logging in as the same
      // student — no continuity across a login, per the study's session_id design.
      resetSession()
      router.push('/')
      router.refresh()
    } catch {
      setError('Something went wrong. Please try again.')
      setIsLoading(false)
    }
  }

  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 flex items-center justify-center px-4 py-8">
      <div className="w-full max-w-md">
        {/* Header */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gradient-to-br from-emerald-500/20 to-emerald-600/10 border border-emerald-500/40 mb-4">
            <div className="text-3xl font-black text-emerald-300">Q</div>
          </div>
          <h1 className="text-3xl font-black text-white mb-2">
            Welcome Back
          </h1>
          <p className="text-slate-400">
            Sign in to continue your learning journey
          </p>
        </div>

        {/* Restricted-access notice. /login is the ONLY page an unauthenticated
            visitor ever reaches -- proxy.ts redirects everything else here -- so
            without this the entire public face of the project was a sign-in form
            captioned "Welcome Back", telling a stranger nothing about what this
            is or why they cannot get in. The full explanation lives on /about,
            which is public to signed-in and signed-out readers alike. */}
        <div className="rounded-xl bg-slate-800/40 border border-slate-700/50 px-4 py-3 mb-6 flex gap-3">
          <Info className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <p className="text-sm text-slate-400 leading-relaxed">
            This is a closed research pilot, open only to students enrolled in the course.
            Signing up needs a join code and a roll number from your instructor.{' '}
            <Link
              href="/about"
              className="text-emerald-400 hover:text-emerald-300 transition-colors font-semibold"
            >
              Read why, or get in touch
            </Link>
            .
          </p>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4 mb-6">
          {/* Error */}
          {error && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/40 px-4 py-3 text-sm text-red-300">
              {error}
            </div>
          )}

          {/* Email Input */}
          <div className="relative group">
            <label className="block text-sm font-semibold text-slate-300 mb-2">
              Email Address
            </label>
            <div className="relative">
              <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl pl-12 pr-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300"
                required
              />
            </div>
          </div>

          {/* Password Input */}
          <div className="relative group">
            <label className="block text-sm font-semibold text-slate-300 mb-2">
              Password
            </label>
            <div className="relative">
              <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl pl-12 pr-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300"
                required
              />
            </div>
          </div>

          {/* Remember Me */}
          <div className="flex items-center justify-between text-sm">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="w-4 h-4 rounded accent-emerald-500" />
              <span className="text-slate-400">Remember me</span>
            </label>
            {/* There is no self-serve password reset -- resets are done by hand.
                This used to be href="#", which looks like a working link and is
                not one. It now goes to the contact block on /about. */}
            <Link
              href="/about#contact"
              className="text-emerald-400 hover:text-emerald-300 transition-colors"
            >
              Forgot password?
            </Link>
          </div>

          {/* Sign In Button */}
          <button
            type="submit"
            disabled={isLoading}
            className="w-full group relative overflow-hidden rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 p-1 shadow-lg hover:shadow-xl transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed mt-6"
          >
            <div className="relative bg-gradient-to-r from-emerald-500 to-emerald-600 group-hover:from-emerald-500 group-hover:to-emerald-600 rounded-[10px] px-6 py-3 flex items-center justify-center gap-2 transition-all duration-300">
              <span className="font-bold text-white">
                {isLoading ? 'Signing in...' : 'Sign In'}
              </span>
              {!isLoading && <ArrowRight className="w-4 h-4" />}
            </div>
          </button>
        </form>

        {/* Divider */}
        <div className="flex items-center gap-3 mb-6">
          <div className="h-px bg-gradient-to-r from-slate-700 to-transparent flex-1" />
          <span className="text-slate-500 text-sm">New here?</span>
          <div className="h-px bg-gradient-to-l from-slate-700 to-transparent flex-1" />
        </div>

        {/* Sign Up Link */}
        <button
          onClick={() => router.push('/signup')}
          className="w-full group relative overflow-hidden rounded-xl bg-slate-800/50 border border-slate-700/50 p-1 shadow-lg hover:shadow-xl hover:border-slate-600/50 transition-all duration-300"
        >
          <div className="relative bg-slate-800/50 group-hover:bg-slate-800/70 rounded-[10px] px-6 py-3 flex items-center justify-center gap-2 transition-all duration-300">
            <span className="font-bold text-white">
              Create Account
            </span>
            <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-white transition-colors" />
          </div>
        </button>

        {/* Footer */}
        <p className="text-center text-slate-500 text-xs mt-8">
          By signing in, you agree to the{' '}
          <Link href="/about#terms" className="text-emerald-400 hover:text-emerald-300 transition-colors">
            terms of use
          </Link>
          {' '}and{' '}
          <Link href="/about#data" className="text-emerald-400 hover:text-emerald-300 transition-colors">
            how this study uses your data
          </Link>
          .
        </p>
      </div>
    </main>
  )
}
