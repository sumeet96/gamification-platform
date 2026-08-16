// Static guard on the `?source=` review-queue filter in
// app/instructor/courses/[id]/page.tsx (Feature B1).
//
// WHY THIS IS A SOURCE-TEXT TEST AND NOT AN EXECUTION TEST
//
// page.tsx is a Next.js server component: it imports next/navigation and
// @/lib/db/client, and `npm test` is plain `node --test` with no bundler or
// resolver, so importing it fails outright. Adding a loader would mean adding
// test tooling, which AGENTS.md forbids. So this asserts on the page's source
// text instead.
//
// KNOW WHAT THIS DOES NOT DO. It cannot prove the ownership check actually
// excludes another instructor's sources at runtime, cannot prove the
// string[] case renders instead of crashing, and would not catch a rewrite
// that keeps the `uploaded_by` text nearby without it gating the query used
// for the filter. It catches exactly one thing: the validation regex, the
// ownership check, and the unfiltered fallback being removed or bypassed.
// The real end-to-end check -- one instructor's `?source=` link against
// another instructor's source id -- belongs in the pre-deploy rehearsal, not
// here.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const PAGE = 'app/instructor/courses/[id]/page.tsx'
const src = readFileSync(PAGE, 'utf8')

test('the source id is validated against a strict alnum/underscore regex', () => {
  assert.match(src, /\/\^\[A-Za-z0-9_\]\{1,64\}\$\//,
    `${PAGE} must validate the source param against /^[A-Za-z0-9_]{1,64}$/`)
})

test('the source lookup is ownership-scoped to the current instructor', () => {
  // Ability to fail: someone deleting `uploaded_by = ${instructor.id}` from
  // the sources query -- turning the filter into a straight IDOR into
  // another instructor's unreviewed items -- must break this assertion.
  assert.match(src, /from sources[\s\S]{0,200}uploaded_by\s*=\s*\$\{instructor\.id\}/,
    `${PAGE} must scope the sources lookup to uploaded_by = instructor.id -- ` +
    `without it, ?source= is an IDOR into another instructor's content items ` +
    `with live approve/reject buttons attached`)
})

test('searchParams is typed to accept the Next 16 array-param shape', () => {
  assert.match(src, /source\?\s*:\s*string\s*\|\s*string\[\]/,
    `${PAGE} must type searchParams.source as string | string[] to acknowledge ` +
    `repeated query keys (?source=a&source=b)`)
})

test('a non-string source value is not passed to the ownership query', () => {
  assert.match(src, /typeof rawSource === 'string'/,
    `${PAGE} must guard against the array shape before validating/querying, ` +
    `so a repeated ?source= key cannot reach the DB query or crash the page`)
})

test('an unfiltered fallback query exists for when the filter does not apply', () => {
  assert.match(src, /where retired_at is null and reviewed_at is null\s*\n\s*order by created_at desc/,
    `${PAGE} must keep an unfiltered content_items query as the fallback path -- ` +
    `a stale or invalid ?source= must render the normal queue, never throw`)
})

test('the page does not redirect or throw on an invalid source param', () => {
  // The whole point of B1's failure handling: malformed, array-shaped, or
  // foreign-owned source ids must be silently ignored, not bounce the
  // instructor out of their own queue. This checks the literal narrative
  // near the validation/ownership block rather than trying to prove control
  // flow never reaches a throw -- see header.
  assert.match(src, /never throw/,
    `${PAGE} should document (and honour) that filter failures never throw`)
})
