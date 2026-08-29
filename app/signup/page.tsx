'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { User, Mail, Lock, Phone, Calendar, Award, ArrowRight, ChevronLeft, KeyRound, Info } from 'lucide-react'
import { useGame } from '@/lib/game/game-context'
import { GENDER_OPTIONS, profileErrorMessage, validateDob, validateGender } from '@/lib/identity/student-profile'

// Display text for each allowlisted gender value. Keyed off GENDER_OPTIONS so a
// value added there without a label here is a TypeScript error rather than a
// blank <option>.
const GENDER_LABELS: Record<(typeof GENDER_OPTIONS)[number], string> = {
  male: 'Male',
  female: 'Female',
  'non-binary': 'Non-binary',
  'prefer-not-to-say': 'Prefer not to say',
}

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
  // Per-field, not a single banner. The banner sits at the top of a long form
  // and these two controls are halfway down it, so a form-level message for
  // them scrolls out of sight and reads as "nothing happened" -- which is the
  // exact failure this validation replaced (see the note beside the fields).
  const [dobError, setDobError] = useState('')
  const [genderError, setGenderError] = useState('')

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target
    setFormData(prev => ({ ...prev, [name]: value }))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setConfirmPasswordError('')
    setDobError('')
    setGenderError('')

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

    // Date of birth and gender are mandatory for students (29 Aug 2026). This
    // is deliberately real validation with a visible message rather than a
    // native `required` attribute: a bare `required` on these same controls is
    // what made this form silently unsubmittable until 20 Aug 2026, and the
    // note beside the fields below explains why it must never come back.
    //
    // Both checks run lib/identity/student-profile.ts, the same module
    // /api/auth/signup runs, so the form can never disagree with the server.
    if (role === 'student') {
      const dobProblem = validateDob(formData.dateOfBirth)
      const genderProblem = validateGender(formData.gender)
      if (dobProblem) setDobError(profileErrorMessage(dobProblem))
      if (genderProblem) setGenderError(profileErrorMessage(genderProblem))
      if (dobProblem || genderProblem) {
        // Both are reported in one pass so the student fixes them together
        // rather than discovering the second only after resubmitting.
        setError('Please complete the highlighted fields.')
        return
      }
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
            DATE OF BIRTH and GENDER are MANDATORY (29 Aug 2026). Phone and education
            level remain optional.

            THE ONE THING THAT MUST NOT COME BACK: a native `required` attribute on these
            controls. All four carried one until 20 Aug 2026 and nothing else agreed with
            it -- the route coerced each to null when absent and handleSubmit validated
            none of them -- so the attribute was the only thing enforcing a rule that
            existed nowhere else. The effect was that a signup with any of them blank
            never reached the network: no error banner, no request, and every server-side
            test still passing. It was found by browser walkthrough, not by review,
            because static checks are structurally blind to it.

            So mandatory is implemented the way that note prescribed: real validation in
            handleSubmit with a visible per-field message, backed by the SAME check in
            /api/auth/signup, both importing lib/identity/student-profile.ts so they
            cannot drift. The server is the gate; the form is the courtesy that says
            which field is wrong.

            Why these two and not the other two: `db/schema.sql` and
            `db/001_add_students.sql` both annotate dob as the research age covariate, and
            there is still no profile or account route anywhere in app/, so a student who
            skips it at signup can never supply it later. With ~110 students enrolling
            from mid-Sept, a sparse covariate is unrecoverable. Gender is collected on the
            same footing and 'prefer-not-to-say' is a real option, which is what keeps a
            mandatory field from being compelled disclosure.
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
                    Date of Birth
                  </label>
                  <div className="relative">
                    <Calendar className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
                    {/* NO `required` attribute, deliberately -- see the note above. The
                        gate is validateDob() in handleSubmit, which renders the message
                        below. aria-invalid carries the state to a screen reader, which a
                        coloured border alone does not. */}
                    <input
                      type="date"
                      name="dateOfBirth"
                      value={formData.dateOfBirth}
                      onChange={handleChange}
                      aria-invalid={dobError ? true : undefined}
                      className={`w-full bg-slate-800/50 border rounded-xl pl-12 pr-4 py-3 text-white placeholder-slate-500 focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300 ${
                        dobError ? 'border-red-500/60' : 'border-slate-700/50 focus:border-emerald-500/50'
                      }`}
                    />
                  </div>
                  {dobError && <p className="mt-2 text-sm text-red-300">{dobError}</p>}
                </div>
              </div>

              {/* Gender Row */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-semibold text-slate-300 mb-2">
                    Gender
                  </label>
                  {/* "Prefer not to say" is what makes this defensible as a mandatory
                      field: nobody has to disclose a gender, only to answer the question
                      rather than skip it. The options are rendered from GENDER_OPTIONS so
                      the form and the server's allowlist cannot drift apart. */}
                  <select
                    name="gender"
                    value={formData.gender}
                    onChange={handleChange}
                    aria-invalid={genderError ? true : undefined}
                    className={`w-full bg-slate-800/50 border rounded-xl px-4 py-3 text-white focus:bg-slate-800/80 focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all duration-300 ${
                      genderError ? 'border-red-500/60' : 'border-slate-700/50 focus:border-emerald-500/50'
                    }`}
                  >
                    <option value="">Select gender</option>
                    {GENDER_OPTIONS.map((g) => (
                      <option key={g} value={g}>
                        {GENDER_LABELS[g]}
                      </option>
                    ))}
                  </select>
                  {genderError && <p className="mt-2 text-sm text-red-300">{genderError}</p>}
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
