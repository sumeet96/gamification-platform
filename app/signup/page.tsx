'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { User, Mail, Lock, Phone, Calendar, Award, ArrowRight, ChevronLeft, KeyRound, Info } from 'lucide-react'
import { useGame } from '@/lib/game/game-context'

export default function Signup() {
  const router = useRouter()
  const { resetSession } = useGame()
  
  const [role, setRole] = useState<'student' | 'instructor'>('student')
  const [joinCode, setJoinCode] = useState('')
  const [rollNumber, setRollNumber] = useState('')
  const [inviteSecret, setInviteSecret] = useState('')
  
  const [formData, setFormData] = useState({
    firstName: '',
    lastName: '',
    email: '',
    phone: '',
    password: '',
    confirmPassword: '',
    dateOfBirth: '',
    gender: '',
    educationLevel: '',
    learningGoals: '',
  })
  
  // Both consent boxes are controlled. The terms box used to be uncontrolled
  // and validated only by the native `required` attribute, which meant
  // handleSubmit -- which validates everything else -- never saw it.
  const [termsAccepted, setTermsAccepted] = useState(false)
  const [consent, setConsent] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState('')
  const [confirmPasswordError, setConfirmPasswordError] = useState('')

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target
    setFormData(prev => ({ ...prev, [name]: value }))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setConfirmPasswordError('')

    if (formData.password.length < 8) {
      setConfirmPasswordError('Password must be at least 8 characters.')
      return
    }
    if (formData.password !== formData.confirmPassword) {
      setConfirmPasswordError('Passwords do not match.')
      return
    }
    if (!termsAccepted) {
      setError('Please agree to the Terms of Service and Privacy Policy to continue.')
      return
    }
    if (role === 'student' && !consent) {
      setError('Please agree to the research consent to continue.')
      return
    }

    setIsLoading(true)

    try {
      const payload = {
        role,
        name: `${formData.firstName} ${formData.lastName}`.trim(),
        email: formData.email,
        password: formData.password,
        ...(role === 'student' ? {
          phone: formData.phone,
          dob: formData.dateOfBirth,
          gender: formData.gender,
          education: formData.educationLevel,
          learningGoals: formData.learningGoals,
          joinCode,
          rollNumber,
          consent,
        } : {
          inviteSecret,
        })
      }

      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) {
        setError(data.error || 'Signup failed. Please try again.')
        setIsLoading(false)
        return
      }
      
      resetSession()
      router.push('/')
      router.refresh()
    } catch {
      setError('Something went wrong. Please try again.')
      setIsLoading(false)
    }
  }

  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
      <div className="w-full max-w-2xl mx-auto">
        {/* Header */}
        <div className="flex items-center gap-4 mb-8">
          <button
            onClick={() => router.push('/login')}
            className="p-2 hover:bg-slate-800/50 rounded-lg transition-colors"
          >
            <ChevronLeft className="w-5 h-5 text-slate-400" />
          </button>
          <div>
            <h1 className="text-3xl font-black text-white">
              Create an Account
            </h1>
            <p className="text-slate-400 text-sm">
              {role === 'student' ? 'Join your course and start earning points' : 'Manage your courses and content'}
            </p>
          </div>
        </div>

        {/* Why the join code and roll number below are not optional. A student
            who is refused here otherwise has no way to tell a bug from a closed
            door, and no address to ask at. /about is public to signed-out and
            signed-in readers alike (lib/site/public-routes.ts). */}
        <div className="rounded-xl bg-slate-800/40 border border-slate-700/50 px-4 py-3 mb-8 flex gap-3">
          <Info className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <p className="text-sm text-slate-400 leading-relaxed">
            Accounts are limited to students enrolled in the course, so you will need the join code
            and a roll number that is on your instructor&apos;s class list.{' '}
            <Link
              href="/about#access"
              className="text-emerald-400 hover:text-emerald-300 transition-colors font-semibold"
            >
              Why this is restricted, and how to reach me
            </Link>
            .
          </p>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit}>
          <fieldset disabled={isLoading} className="space-y-6">
          
          {/* Role Toggle */}
          <div className="flex p-1 bg-slate-800/50 rounded-xl mb-6 border border-slate-700/50">
            <button
              type="button"
              onClick={() => setRole('student')}
              className={`flex-1 py-2.5 text-sm font-semibold rounded-lg transition-all duration-200 ${
                role === 'student'
                  ? 'bg-emerald-500 text-white shadow-lg'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Student
            </button>
            <button
              type="button"
              onClick={() => setRole('instructor')}
              className={`flex-1 py-2.5 text-sm font-semibold rounded-lg transition-all duration-200 ${
                role === 'instructor'
                  ? 'bg-emerald-500 text-white shadow-lg'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Instructor
            </button>
          </div>

          {/* Error */}
          {error && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/40 px-4 py-3 text-sm text-red-300 animate-in fade-in slide-in-from-top-2">
              {error}
            </div>
          )}

          {/* Code Row */}
          {role === 'student' ? (
            <>
              <div>
                <label className="block text-sm font-semibold text-slate-300 mb-2">
                  Course Join Code
                </label>
                <div className="relative">
                  <Award className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
                  <input
                    type="text"
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                    placeholder="e.g. XLRI-99X"
                    className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl pl-12 pr-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300 uppercase"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-300 mb-2">
                  Roll Number
                </label>
                <div className="relative">
                  <Award className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
                  <input
                    type="text"
                    value={rollNumber}
                    onChange={(e) => setRollNumber(e.target.value.toUpperCase())}
                    placeholder="e.g. G25111"
                    className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl pl-12 pr-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300 uppercase"
                    required
                  />
                </div>
              </div>
            </>
          ) : (
            <div>
              <label className="block text-sm font-semibold text-slate-300 mb-2">
                Professor Invite Secret
              </label>
              <div className="relative">
                <KeyRound className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
                <input
                  type="password"
                  value={inviteSecret}
                  onChange={(e) => setInviteSecret(e.target.value)}
                  placeholder="Enter administrator access code"
                  className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl pl-12 pr-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300"
                  required
                />
              </div>
            </div>
          )}

          {/* Name Row */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-semibold text-slate-300 mb-2">
                First Name
              </label>
              <div className="relative">
                <User className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
                <input
                  type="text"
                  name="firstName"
                  value={formData.firstName}
                  onChange={handleChange}
                  placeholder="John"
                  className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl pl-12 pr-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300"
                  required
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-300 mb-2">
                Last Name
              </label>
              <div className="relative">
                <User className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
                <input
                  type="text"
                  name="lastName"
                  value={formData.lastName}
                  onChange={handleChange}
                  placeholder="Doe"
                  className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl pl-12 pr-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300"
                  required
                />
              </div>
            </div>
          </div>

          {/* Email */}
          <div>
            <label className="block text-sm font-semibold text-slate-300 mb-2">
              Email Address
            </label>
            <div className="relative">
              <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
              <input
                type="email"
                name="email"
                value={formData.email}
                onChange={handleChange}
                placeholder="you@example.com"
                className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl pl-12 pr-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300"
                required
              />
            </div>
          </div>

          {/* Student-Only Extended Profile */}
          {/*
            All four controls below (phone, date of birth, gender, education level) are
            OPTIONAL, and carried a native `required` attribute until 20 Aug 2026 that said
            otherwise. Nothing else agreed with it: /api/auth/signup coerces each to null when
            absent, handleSubmit above validates none of them, and no downstream query reads
            them. The attribute was the only thing making them mandatory -- a cousin of the
            attribute-only-validation trap the terms checkbox fell into (see its note above),
            but the opposite failure: there the attribute was the only check of a rule that
            DID exist, here it was enforcing a rule that existed nowhere else.

            Found by browser walkthrough, not by review: a signup with these left blank never
            reaches the network, so no error banner renders and every server-side test still
            passes. Static checks are structurally blind to it.

            DOB IS NOT SETTLED, and this comment does not settle it. `db/schema.sql:34` and
            `db/001_add_students.sql:28` both annotate the column `-- age covariate for the
            research`, so the research intent to collect it is on record even though nothing
            reads it yet and the column has always been nullable. Making the field optional is
            therefore a real trade, not a free correction: there is no profile or account route
            anywhere in `app/`, so a student who skips DOB at signup can NEVER supply it later,
            and with ~110 students enrolling from mid-Sept a sparse age covariate would be
            unrecoverable.

            Optional is the deliberate INTERIM default, on the grounds that a silently
            unsubmittable form is the worse failure and that compelling a date of birth and a
            gender to enrol needs consent justification rather than a form attribute. If Prof.
            Singh wants age as a covariate, the fix is real client-side validation with a
            visible error message plus a superseding note on the schema annotation -- not
            restoring a bare `required`. Tracked as an open question, not as done.
          */}
          {role === 'student' && (
            <>
              {/* Phone Row */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-semibold text-slate-300 mb-2">
                    Phone Number<span className="ml-2 font-normal text-slate-500">(optional)</span>
                  </label>
                  <div className="relative">
                    <Phone className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
                    <input
                      type="tel"
                      name="phone"
                      value={formData.phone}
                      onChange={handleChange}
                      placeholder="+1 (555) 000-0000"
                      className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl pl-12 pr-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-slate-300 mb-2">
                    Date of Birth<span className="ml-2 font-normal text-slate-500">(optional)</span>
                  </label>
                  <div className="relative">
                    <Calendar className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
                    <input
                      type="date"
                      name="dateOfBirth"
                      value={formData.dateOfBirth}
                      onChange={handleChange}
                      className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl pl-12 pr-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300"
                    />
                  </div>
                </div>
              </div>

              {/* Gender Row */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-semibold text-slate-300 mb-2">
                    Gender<span className="ml-2 font-normal text-slate-500">(optional)</span>
                  </label>
                  <select
                    name="gender"
                    value={formData.gender}
                    onChange={handleChange}
                    className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl px-4 py-3 text-white focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300"
                  >
                    <option value="">Select gender</option>
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                    <option value="non-binary">Non-binary</option>
                    <option value="prefer-not-to-say">Prefer not to say</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-slate-300 mb-2">
                    Education Level<span className="ml-2 font-normal text-slate-500">(optional)</span>
                  </label>
                  <select
                    name="educationLevel"
                    value={formData.educationLevel}
                    onChange={handleChange}
                    className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl px-4 py-3 text-white focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300"
                  >
                    <option value="">Select level</option>
                    <option value="high-school">High School</option>
                    <option value="bachelor">Bachelor&apos;s</option>
                    <option value="master">Master&apos;s</option>
                    <option value="phd">PhD</option>
                    <option value="professional">Professional</option>
                  </select>
                </div>
              </div>

              {/* Learning Goals */}
              <div>
                <label className="block text-sm font-semibold text-slate-300 mb-2">
                  What are your learning goals?
                </label>
                <textarea
                  name="learningGoals"
                  value={formData.learningGoals}
                  onChange={handleChange}
                  placeholder="E.g., Improve my math skills, prepare for exams, learn new languages..."
                  rows={3}
                  className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl px-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300 resize-none"
                />
              </div>
            </>
          )}

          {/* Password Row */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-semibold text-slate-300 mb-2">
                Password
              </label>
              <div className="relative">
                <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
                <input
                  type="password"
                  name="password"
                  value={formData.password}
                  onChange={handleChange}
                  placeholder="••••••••"
                  className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl pl-12 pr-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300"
                  required
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-300 mb-2">
                Confirm Password
              </label>
              <div className="relative">
                <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
                <input
                  type="password"
                  name="confirmPassword"
                  value={formData.confirmPassword}
                  onChange={handleChange}
                  placeholder="••••••••"
                  className="w-full bg-slate-800/50 border border-slate-700/50 rounded-xl pl-12 pr-4 py-3 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300"
                  required
                />
              </div>
              {confirmPasswordError && (
                <p className="mt-2 text-sm text-red-300">{confirmPasswordError}</p>
              )}
            </div>
          </div>

          <div className="space-y-4">
            {/* Terms Checkbox */}
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(e) => setTermsAccepted(e.target.checked)}
                className="w-5 h-5 rounded accent-emerald-500 mt-0.5"
                required
              />
              <span className="text-slate-400 text-sm leading-relaxed">
                I agree to the{' '}
                <Link
                  href="/about#terms"
                  target="_blank"
                  className="text-emerald-400 hover:text-emerald-300 transition-colors"
                >
                  terms of use
                </Link>
                {' '}and I have read{' '}
                <Link
                  href="/about#data"
                  target="_blank"
                  className="text-emerald-400 hover:text-emerald-300 transition-colors"
                >
                  what data this study collects
                </Link>
              </span>
            </label>

            {/* Research Consent Checkbox (Student Only) */}
            {role === 'student' && (
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                  className="w-5 h-5 rounded accent-emerald-500 mt-0.5"
                  required
                />
                <span className="text-slate-400 text-sm leading-relaxed">
                  I agree that my gameplay data may be used in anonymized research.{' '}
                  <Link
                    href="/about#data"
                    target="_blank"
                    className="text-emerald-400 hover:text-emerald-300 transition-colors"
                  >
                    What this means
                  </Link>
                </span>
              </label>
            )}
          </div>

          {/* Sign Up Button */}
          <button
            type="submit"
            disabled={isLoading}
            className="w-full group relative overflow-hidden rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 p-1 shadow-lg hover:shadow-xl transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed mt-4"
          >
            <div className="relative bg-gradient-to-r from-emerald-500 to-emerald-600 group-hover:from-emerald-500 group-hover:to-emerald-600 rounded-[10px] px-6 py-3 flex items-center justify-center gap-2 transition-all duration-300">
              <span className="font-bold text-white">
                {isLoading ? 'Creating Account...' : 'Create Account'}
              </span>
              {!isLoading && <ArrowRight className="w-4 h-4" />}
            </div>
          </button>
          </fieldset>
        </form>

        {/* Sign In Link */}
        <div className="text-center mt-6">
          <p className="text-slate-400">
            Already have an account?{' '}
            <button
              onClick={() => router.push('/login')}
              className="text-emerald-400 hover:text-emerald-300 font-semibold transition-colors"
            >
              Sign in
            </button>
          </p>
        </div>
      </div>
    </main>
  )
}
