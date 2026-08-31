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
  title: 'About this study | Adaptive Learning Game',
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
            This is a research platform rather than a public product. Only students enrolled in
            one elective can use it, and only while that course is running.
          </p>
        </header>

        <div className="space-y-10">
          <Section id="what" title="What this is">
            <p>
              A gamified adaptive-learning platform, built as a research artifact. It is a
              dashboard of short games (quizzes, word and matching puzzles, a crossword) generated
              from the material of a single course. The study looks at how students engage with
              gamified practice, and how that engagement relates to what they learn.
            </p>
            <p>
              I develop and run it at {CONTACT.institution} under academic supervision, and it is
              being piloted with one elective cohort.
            </p>
          </Section>

          <Section id="access" title="Why you can't sign in">
            <p>
              Access is closed on purpose. Creating an account takes two things, and both of them
              come from the course instructor: a{' '}
              <strong className="text-slate-100">join code</strong>, and a{' '}
              <strong className="text-slate-100">roll number</strong> that already appears on that
              course&apos;s class list. A roll number can claim exactly one account, so nobody can
              hold two.
            </p>
            <p>
              None of that is about secrecy. The dataset has to stay clean, and every question
              attempt becomes a row in it, so an account from outside the cohort would leave behind
              records belonging to no participant and covered by no consent. The content is not
              mine to publish either, since the games are generated from one instructor&apos;s
              course material. And the answer keys live in the system. Scoring runs on the server
              so that no answer key ever reaches a browser, which a public account would undermine.
            </p>
            <p>
              The source repository is private for those same reasons. It holds the study design,
              the generated question bank, and the answer keys.
            </p>
            <p className="text-slate-400">
              There is no waiting list, and no general sign-up. If you are on the course and the
              sign-up form keeps refusing your roll number, that is worth an email. My address is{' '}
              <a href="#contact" className="text-emerald-400 hover:text-emerald-300 transition-colors">
                further down this page
              </a>
              .
            </p>
          </Section>

          <Section id="data" title="What this collects, if you take part">
            <p>In plain language, here is what you agree to when you sign up.</p>
            <ul className="list-disc pl-5 space-y-2 marker:text-emerald-500/60">
              <li>
                When you register I store your name, email address, roll number, date of birth
                and gender. Those last two are required because age and gender are background
                variables in the analysis, and there is no way to add them to your record
                afterwards. Gender includes a &quot;prefer not to say&quot; option, which counts
                as an answer. Your phone number, education level and learning goals are optional,
                so leave them blank if you would rather. Your password itself is never stored,
                only a cryptographic hash of it.
              </li>
              <li>
                While you play, every question produces one record: which item you saw, whether you
                got it right, how long you took, the points awarded, and the round and session it
                belonged to. That log is what the research is made of, and collecting it is why the
                platform exists.
              </li>
              <li>
                {/* Factor A of the 2x2 (DECISIONS.md, "The experimental design is a 2x2
                    factorial"). One of the two places students are treated differently
                    from each other, and therefore one of the two things a consent summary
                    cannot omit. The coin flip is app/api/auth/signup/route.ts and
                    app/api/courses/join/route.ts -> assignExperimentalArm().

                    REWRITTEN 1 Sep 2026. This used to say the timed games "come in two
                    settings, one of which gives you roughly twice as long as the other",
                    which described the OLD tight-vs-generous dose. Factor A became
                    timer-vs-no-timer on 31 Aug (LIVE_EXPERIMENTAL_ARMS is
                    ['time-tight','time-off']), so half of students now get no countdown
                    at all and the old wording described a study that no longer exists.

                    Worded without naming the arms, because the internal labels would
                    invite students to compare which one they got. */}
                The games that can be timed either run with a countdown or run without one, and
                which of those you get is decided by chance when you sign up. Nobody picks it, and
                it does not change later. Comparing the two is the point of the study. It has no
                bearing on your course grade.
              </li>
              <li>
                {/* Factor B, drawn independently of Factor A -- assignComparisonArm().
                    Disclosed BEFORE it is built, and before the first real student signs
                    up, on purpose: students.consented_at stores no text version, so a
                    student who consents under wording that omits this could not be told
                    apart later, and the exposure is planned for partway through term.
                    Hedged with "may not run at all" because it is unbuilt and still needs
                    the supervisor's sign-off (docs/PROJECT_MAP.md L1); if it is dropped,
                    nothing here becomes untrue. Same discipline as above -- the arms are
                    not named. */}
                Separately, and also by chance, some students will be shown how their accuracy
                compares with classmates who are playing on the same settings, and some will not.
                If you are shown it, it appears as a broad band rather than an exact position, and
                classmates appear under nicknames rather than real names. That second coin flip is
                independent of the first and is also fixed when you sign up. This part may not run
                at all; if it does, it will begin partway through the course.
              </li>
              <li>
                In the analysis, those records are keyed to an internal identifier rather than to
                your name or email, and results are reported in aggregate. Nothing published
                identifies an individual student.
              </li>
              <li>
                Signing in uses a single signed cookie that expires after 24 hours, and signing out
                clears it. There are no third-party tracking or advertising cookies.
              </li>
              <li>
                The app is hosted on Vercel, its database runs on Neon, and Vercel&apos;s aggregate
                page analytics is switched on. Your data is not sold, and nobody outside the
                research and your course instructor sees your records &mdash; with one exception.
                {/* Deliberately NOT "if you are in the half that sees it". The peer pool is
                    scoped by course and by time setting, not by who is being shown the
                    comparison, so a student who never sees a standing still contributes to
                    everyone else's. Consent has to describe whose data goes IN, not just who
                    gets to look. */}
                {' '}If the comparison described above runs, classmates who are shown it see a broad
                accuracy band worked out from your play, under a nickname &mdash; and that is true
                whether or not you are one of the people shown it yourself. What they never see is
                your name, your roll number, your answers, or any individual question you got
                wrong.
              </li>
            </ul>
            <p>
              Taking part is voluntary. Your scores are not a course grade, and deciding not to play
              will not affect your standing on the course. If you want to withdraw, email me and I
              will close your account and take your records out of the analysis.
            </p>
          </Section>

          <Section id="terms" title="Terms of use">
            <p>
              A pilot this size does not need a long agreement. By using the platform you accept
              that:
            </p>
            <ul className="list-disc pl-5 space-y-2 marker:text-emerald-500/60">
              <li>
                It comes as it is, for the pilot, with no promise about availability. It may change
                or go offline while the study runs, and it comes down once the course ends.
              </li>
              <li>
                The account is yours alone. Do not share your credentials or play on someone
                else&apos;s behalf, because a second person on one account corrupts that
                person&apos;s data.
              </li>
              <li>
                You will not try to extract answer keys, tamper with scoring, or reach another
                participant&apos;s data. I would far rather hear about a genuine bug than not.
                Deliberate attacks on the study are a different matter.
              </li>
              <li>
                The course material behind the games belongs to its author, and is not yours to
                redistribute.
              </li>
            </ul>
            <p className="text-slate-400">
              Questions about any of this, before or after you sign up, go to the address below.
            </p>
          </Section>

          <Section id="contact" title="Getting in touch">
            <p>
              Write to me directly. That goes for students who cannot sign in, for researchers or
              instructors curious about the artifact, and for anyone who landed on this page by
              accident. I read what arrives, and I answer it.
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
                      'Adaptive Learning Game enquiry'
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
                    My contact details are still being finalised. In the meantime, please go
                    through the course instructor.
                  </p>
                )}
              </div>
            </div>

            <p className="text-slate-400 text-sm">
              If you are on the course and stuck at sign-up, include your roll number and the exact
              message you saw. That is usually enough for me to fix it in one reply.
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
