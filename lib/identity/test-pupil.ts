// The permanent test pupil: T-808.
//
// WHAT THIS IS
//
// One reserved roll number that exists on every course roster, so end-to-end
// student testing always has an account to run through and that account is
// always the SAME, always identifiable, and always removable in one command.
//
// The alternative is what the pilot database already has: three ad-hoc dummy
// students and 133 self-test events, none of them marked as test data, which
// now have to be excluded from analysis by remembering which ids they were
// (HANDOFF.md §33). A reserved roll number turns that from remembering into a
// predicate.
//
// WHY IT IS A ROSTER ROW AND NOT A BRANCH IN SIGNUP
//
// The obvious implementation is `if (roll === 'T808') skip the roster check` in
// app/api/auth/signup/route.ts. That is rejected. The claim statement in that
// route is the security boundary for student identity -- it locks the roster
// row, inserts the student FROM the claim so the roll number can never come
// from the request body, and closed the plus-addressing hole in db/025. A
// bypass branch inside it is exactly the shape of defect that shipped twice in
// the round-token work: clean-looking, fully reviewed, and exploitable.
//
// So T-808 gets NO special case anywhere in the auth path. It is an ordinary
// unclaimed roster row, seeded by db/037 for existing courses and by
// createCourse() for new ones. It is claimed by the ordinary claim CTE, subject
// to the ordinary locking, and refused a second time by the ordinary unique
// index. The signup route does not know it exists.
//
// WHAT THIS MEANS IN PRACTICE
//
// `students_roll_number_upper_idx` is GLOBAL and partial on non-null roll
// numbers, so exactly ONE T-808 student row can exist across the whole
// database, not one per course. Signing up as T-808 therefore also closes the
// row against anyone else -- claim it early. To test signup again, run
// scripts/reset-test-pupil.mjs, which purges the account and returns the roster
// rows to unclaimed.

/**
 * The reserved roll number, ALREADY NORMALISED.
 *
 * Written as it is stored. `normaliseRollNumber` strips the hyphen and
 * uppercases, so a tester may type "T-808", "t-808" or "t808" at signup and all
 * three arrive here. The stored form must satisfy
 * `course_roster_roll_number_normalised_check` (`^[A-Z0-9]+$`), which is why the
 * constant carries no hyphen.
 */
export const TEST_PUPIL_ROLL = 'T808'

/**
 * What the instructor sees in their roster list. Deliberately self-describing:
 * Prof. Singh will see this row beside his real students, and it must read as
 * obviously not one of them rather than as a mystery entry he might delete or
 * wonder about.
 */
export const TEST_PUPIL_NAME = 'T-808 — reserved test account (not a student)'

/**
 * True if a roll number is the reserved one. Takes a NORMALISED value, the same
 * as everything else that compares roll numbers -- pass the output of
 * `normaliseRollNumber`, not raw user input.
 *
 * Use this to exclude the test pupil from anything that feeds the paper. It is
 * the whole reason the roll number is reserved rather than arbitrary.
 */
export function isTestPupilRoll(normalised: string): boolean {
  return normalised === TEST_PUPIL_ROLL
}
