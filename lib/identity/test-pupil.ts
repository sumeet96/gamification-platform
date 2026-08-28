// The reserved test pupils: T808C<courseId>, one per course.
//
// WHAT THIS IS
//
// A reserved roll number on every course roster, so end-to-end student testing
// always has an account to run through and those accounts are always the same,
// always identifiable, and always removable in one command.
//
// The alternative is what the pilot database already has: three ad-hoc dummy
// students and 133 self-test events, none marked as test data, which now have
// to be excluded from analysis by remembering which ids they were (HANDOFF.md
// §33). A reserved roll number turns remembering into a predicate.
//
// WHY ONE PER COURSE AND NOT ONE GLOBAL 'T808'
//
// The first version of this file used a single global 'T808'. It could not
// work, for a reason that has nothing to do with test accounts:
//
//   students_roll_number_upper_idx is GLOBAL and partial on non-null roll
//   numbers, so exactly one student may hold any given roll number across the
//   whole database. A single T808 would therefore be welded to whichever course
//   it signed up for FIRST, and its roster rows on every other course would be
//   permanently unclaimable -- claiming one requires inserting a second T808
//   student, which the index refuses, rolling the whole claim CTE back.
//
// And even setting the index aside, one account still could not test two
// courses, because lib/auth/current-student.ts resolves a student's course with
// `order by enrolled_at asc limit 1`. A student with two enrollments is served
// the OLDEST one silently -- the second course would be invisible, and their
// event rows would be stamped with the wrong course_id. One student is one
// course, everywhere in this app.
//
// So the course id goes in the roll number. Each course gets its own test
// student, they never collide, and they all still match one predicate.
//
// WHY IT IS A ROSTER ROW AND NOT A BRANCH IN SIGNUP
//
// The obvious implementation is `if (roll is a test pupil) skip the roster
// check` in app/api/auth/signup/route.ts. That is rejected. The claim statement
// in that route is the security boundary for student identity -- it locks the
// roster row and inserts the student FROM the claim so roll_number can never
// originate in the request body, which is what closed the plus-addressing hole
// in db/025. A bypass branch inside it is exactly the shape of defect that
// shipped twice in the round-token work: clean-looking, reviewed, exploitable.
//
// These are ordinary unclaimed roster rows, seeded by db/038 and by
// createCourse(). They are claimed by the ordinary claim CTE, locked by the
// ordinary `claimed_by is null`, and refused a second time by the ordinary
// unique index. The signup route does not know they exist.

/**
 * Prefix every reserved roll number carries. Uppercase letters and digits only,
 * because course_roster_roll_number_normalised_check enforces `^[A-Z0-9]+$` and
 * lib/identity/roll-number.ts strips everything else.
 */
export const TEST_PUPIL_PREFIX = 'T808C'

/** Shape of a reserved roll number: the prefix followed by a course id. */
export const TEST_PUPIL_ROLL_PATTERN = /^T808C[0-9]+$/

/**
 * The reserved roll number for one course, ALREADY NORMALISED.
 *
 * Accepts the course id as number or string because courses.id is a bigserial
 * and reaches JavaScript as a string through both the pg and Neon drivers --
 * taking only `number` here would silently stringify to something wrong the
 * first time a real row is passed in.
 *
 * A tester may type "T-808-C8", "t808c8" or "T808C8"; normaliseRollNumber
 * strips the separators and uppercases, so all three arrive as the stored form.
 */
export function testPupilRoll(courseId: number | string): string {
  return `${TEST_PUPIL_PREFIX}${String(courseId)}`
}

/**
 * What the instructor sees in their roster list. Deliberately self-describing:
 * Prof. Singh will see this row beside ~110 real names, and it must read as
 * obviously synthetic rather than as a mystery entry he might delete -- which
 * would break end-to-end testing -- or count as a student.
 */
export function testPupilName(courseId: number | string): string {
  return `${testPupilRoll(courseId)} — reserved test account (not a student)`
}

/**
 * True if a roll number is one of the reserved ones. Takes a NORMALISED value,
 * like everything else that compares roll numbers -- pass the output of
 * `normaliseRollNumber`, not raw user input.
 *
 * Use this to exclude test pupils from anything that feeds the paper. It is the
 * whole reason the roll numbers are reserved rather than arbitrary.
 */
export function isTestPupilRoll(normalised: string): boolean {
  return TEST_PUPIL_ROLL_PATTERN.test(normalised)
}

/**
 * SQL LIKE pattern matching every reserved roll number, for the purge script
 * and for any analysis query that has to exclude them server-side.
 *
 * Deliberately paired with the regex above rather than replacing it: LIKE
 * cannot express "digits only", so `upper(roll_number) like 'T808C%'` is the
 * broader net. Anything it catches is still checked against
 * TEST_PUPIL_ROLL_PATTERN before being acted on.
 */
export const TEST_PUPIL_LIKE = `${TEST_PUPIL_PREFIX}%`
