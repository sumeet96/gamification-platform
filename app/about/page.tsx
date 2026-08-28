import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft, Mail } from 'lucide-react'
import { CONTACT, isConfigured, splitEmail } from '@/lib/site/contact'

// The one page a stranger can read. Everything else in this app redirects an
// unauthenticated request to /login (proxy.ts), which meant the entire public
// face of the project was a sign-in form captioned "Welcome Back" -- no statement
// of what the app is, who runs it, why the visitor cannot get in, or how to ask.
//
// This is a server component on purpose: it holds no state and runs no effects,
// so shipping React event-handler machinery for it would be waste. The anchors
// below (#access, #data, #terms, #contact) are linked from the login footer and
// from the signup consent checkboxes, so renaming an id breaks those links.

export const metadata: Metadata = {
  title: 'About this study — Adaptive Learning Game',
  description:
    'A closed research pilot at XLRI Jamshedpur. What this platform is, why access is restricted to enrolled students, what data the study collects, and how to get in touch.',
}

const email = splitEmail(CONTACT.email)
const hasEmail = isConfigured(CONTACT.email)
const hasLinkedin = isConfigured(CONTACT.linkedin)
const hasRole = isConfigured(CONTACT.role)

// lucide-react v1 dropped its brand icons, so there is no <Linkedin />. Inlining
// the mark keeps the link recognisable without pulling in an icon dependency for
// one glyph. aria-hidden because the adjacent text already names the destination.
function LinkedInMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M4.98 3.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5ZM2.9 21.5V9.75h4.16V21.5H2.9Zm7.03 0V9.75h3.99v1.6h.06c.56-1.02 1.92-2.1 3.95-2.1 4.22 0 5 2.71 5 6.23V21.5h-4.15v-5.62c0-1.34-.03-3.07-1.9-3.07-1.9 0-2.19 1.46-2.19 2.97V21.5H9.93Z" />
    </svg>
  )
}

function Section({
  id,
  title,
  children,
}: {
  id: string
  title: string
  children: React.ReactNode
}) {
  return (
    <section id={id} className="scroll-mt-8">
      <h2 className="text-xl font-bold text-white mb-3">{title}</h2>
      <div className="space-y-3 text-slate-300 leading-relaxed">{children}</div>
    </section>
  )
}

export default function About() {
  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-10">
      <div className="w-full max-w-2xl mx-auto">
        <Link
          href="/login"
          className="inline-flex items-center gap-2 text-sm text-slate-400 hover:text-slate-200 transition-colors mb-8"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to sign in
        </Link>

        <header className="mb-10">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-gradient-to-br from-emerald-500/20 to-emerald-600/10 border border-emerald-500/40 mb-5">
            <div className="text-2xl font-black text-emerald-300">Q</div>
          </div>
          <h1 className="text-3xl font-black text-white mb-3">About this study</h1>
          <p className="text-slate-400 leading-relaxed">
            This is a research platform, not a public product. It is open only to students
            enrolled in one elective, and only for the duration of that course.
          </p>
        </header>

        <div className="space-y-10">
          <Section id="what" title="What this is">
            <p>
              A gamified adaptive-learning platform built as a research artifact: a dashboard of
              short games — quizzes, word and matching puzzles, a crossword — generated from the
              material of a single course. It exists to study how students engage with gamified
              practice and how that engagement relates to what they learn.
            </p>
            <p>
              It is being developed and run at {CONTACT.institution} under academic supervision,
              and piloted with one elective cohort.
            </p>
          </Section>

          <Section id="access" title="Why you can't sign in">
            <p>
              Access is deliberately closed. Creating an account needs two things you can only get
              from the course instructor: a <strong className="text-slate-100">join code</strong>{' '}
              for the course, and a <strong className="text-slate-100">roll number</strong>{' '}
              that
              already appears on that course&apos;s class list. One roll number can claim exactly
              one account, so nobody can hold two.
            </p>
            <p>There are three reasons for that, and none of them is that the work is secret:</p>
            <ul className="list-disc pl-5 space-y-2 marker:text-emerald-500/60">
              <li>
                <strong className="text-slate-100">The data has to stay clean.</strong>{' '}
                Every
                question attempt is a row in the research dataset. Accounts from outside the cohort
                would put records in it that belong to no participant and no consent.
              </li>
              <li>
                <strong className="text-slate-100">The content is not mine to publish.</strong>{' '}
                The
                games are generated from a specific instructor&apos;s course material.
              </li>
              <li>
                <strong className="text-slate-100">The answers are in there.</strong>{' '}
                Scoring runs
                on the server precisely so the answer key never reaches a browser. A public account
                would be a way around that.
              </li>
            </ul>
            <p>
              The source repository is private for the same reasons — it holds the study design, the
              generated question bank and its answer keys.
            </p>
            <p className="text-slate-400">
              There is no waiting list and no general sign-up. If you are on the course and the
              sign-up form is refusing your roll number, that is worth an email — see{' '}
              <a href="#contact" className="text-emerald-400 hover:text-emerald-300 transition-colors">
                below
              </a>
              .
            </p>
          </Section>

          <Section id="data" title="What this collects, if you take part">
            <p>This is the plain-language version of what you agree to at sign-up.</p>
            <ul className="list-disc pl-5 space-y-2 marker:text-emerald-500/60">
              <li>
                <strong className="text-slate-100">When you register:</strong>{' '}
                your name, email
                address and roll number, plus optional profile details you can leave blank (phone,
                date of birth, gender, education level, learning goals). Your password is never
                stored — only a cryptographic hash of it.
              </li>
              <li>
                <strong className="text-slate-100">While you play:</strong>{' '}
                one record per question
                — which item you saw, whether you got it right, how long you took, the points
                awarded, and which round and session it belonged to.{' '}
                <em className="text-slate-400">
                  This log is the study. It is the reason the platform exists.
                </em>
              </li>
              <li>
                {/* The one place students are treated differently from each other, and
                    therefore the one thing a consent summary cannot omit. The coin flip
                    is app/api/auth/signup/route.ts -> assignExperimentalArm(); the 2x is
                    GENEROUS_TIME_DOSE vs TIGHT_TIME_DOSE in lib/game/engine.ts. Worded
                    without naming the arms, because the internal labels
                    ('time-tight'/'time-generous') would invite students to compare
                    which one they got. */}
                <strong className="text-slate-100">Which version you get:</strong>{' '}
                on the games that are timed, there are two settings — one gives about
                twice as long to answer as the other. Which one you get is decided by
                chance when you sign up, is not chosen by anyone, and does not change
                afterwards. Comparing those two settings is what the study is for. It
                has no bearing on your course grade.
              </li>
              <li>
                <strong className="text-slate-100">In the analysis:</strong>{' '}
                those records are keyed
                to an internal identifier, not to your name or email, and results are reported in
                aggregate. No individual student is identified in anything published.
              </li>
              <li>
                <strong className="text-slate-100">Signing in:</strong>{' '}
                a single signed cookie that
                expires after 24 hours. Signing out clears it. No third-party tracking or
                advertising cookies are used.
              </li>
              <li>
                <strong className="text-slate-100">Infrastructure:</strong>{' '}
                the app is hosted on
                Vercel and its database on Neon, and Vercel&apos;s aggregate page analytics is
                enabled. Your data is not sold, and is not shared with anyone outside the research
                and the course instructor.
              </li>
            </ul>
            <p>
              Taking part is voluntary. Your scores are not a course grade, and choosing not to play
              does not affect your standing on the course. If you want to withdraw, email me and I
              will close your account and exclude your records from the analysis.
            </p>
          </Section>

          <Section id="terms" title="Terms of use">
            <p>
              Short version, because a pilot this size does not need a long one. By using the
              platform you agree that:
            </p>
            <ul className="list-disc pl-5 space-y-2 marker:text-emerald-500/60">
              <li>
                It is provided as it is, for the pilot, with no guarantee of availability. It may
                change or go offline while the study runs, and it will be taken down after the
                course ends.
              </li>
              <li>
                The account is yours alone. Do not share your credentials or play on someone
                else&apos;s behalf — a second person on one account corrupts that person&apos;s
                data.
              </li>
              <li>
                You will not try to extract answer keys, tamper with scoring, or reach another
                participant&apos;s data. Genuine bugs are welcome and I would much rather hear about
                them than not; deliberate attacks on the study are a different thing.
              </li>
              <li>
                The course material behind the games belongs to its author and is not yours to
                redistribute.
              </li>
            </ul>
            <p className="text-slate-400">
              Questions about any of this, before or after you sign up, go to the same address below.
            </p>
          </Section>

          <Section id="contact" title="Getting in touch">
            <p>
              Whether you are a student who cannot sign in, a researcher or instructor curious about
              the artifact, or someone who found this page by accident — write to me directly. Real
              messages get a real reply.
            </p>

            <div className="rounded-2xl bg-slate-800/40 border border-slate-700/50 p-5 mt-4">
              <div className="mb-4">
                <div className="font-bold text-white">{CONTACT.name}</div>
                {hasRole && (
                  <div className="text-sm text-slate-400">
                    {CONTACT.role}, {CONTACT.institution}
                  </div>
                )}
              </div>

              <div className="space-y-3">
                {hasEmail && (
                  <a
                    href={`mailto:${CONTACT.email}?subject=${encodeURIComponent(
                      'Adaptive Learning Game — enquiry'
                    )}`}
                    className="flex items-center gap-3 text-emerald-400 hover:text-emerald-300 transition-colors break-all"
                  >
                    <Mail className="w-5 h-5 shrink-0" />
                    {/* Split across spans so the address is not sitting in the markup
                        as one harvestable string. See lib/site/contact.ts. */}
                    <span>
                      <span>{email.local}</span>
                      <span>@</span>
                      <span>{email.domain}</span>
                    </span>
                  </a>
                )}

                {hasLinkedin && (
                  <a
                    href={CONTACT.linkedin}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-3 text-emerald-400 hover:text-emerald-300 transition-colors"
                  >
                    <LinkedInMark className="w-5 h-5 shrink-0" />
                    Message me on LinkedIn
                  </a>
                )}

                {!hasEmail && !hasLinkedin && (
                  <p className="text-slate-400 text-sm">
                    Contact details are being finalised — please reach out through the course
                    instructor in the meantime.
                  </p>
                )}
              </div>
            </div>

            <p className="text-slate-400 text-sm">
              If you are on the course and stuck at sign-up, include your roll number and the exact
              message you saw. That is usually enough to fix it in one reply.
            </p>
          </Section>
        </div>

        <footer className="mt-12 pt-6 border-t border-slate-800">
          <Link
            href="/login"
            className="text-emerald-400 hover:text-emerald-300 transition-colors text-sm"
          >
            ← Back to sign in
          </Link>
        </footer>
      </div>
    </main>
  )
}
