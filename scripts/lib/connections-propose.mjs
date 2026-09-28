// Pure Connections group-PROPOSAL helpers -- increment 4 of the "one upload -> all six game tiles"
// plan ("Connections -- propose from `content_items`, not the PDF"). NO fs, NO process.argv, NO
// neon, NO process.exit, NO console (an optional `log` callback stands in, same convention as
// scripts/lib/crossword-author.mjs). MUST NOT call loadEnv() -- that rule applies to every module
// under scripts/lib/, not just the CLI-adjacent ones.
//
// WHY PROPOSE FROM content_items INSTEAD OF THE PDF (DECISIONS.md "Connections groups are proposed
// from `content_items`, not from the PDF, 17 Aug 2026"): scripts/spike-connections-harvest.mjs read
// a deck directly and asked a model to invent groups of free-text member strings; roughly half its
// output failed in three classes (docs/architecture/games-and-content-findings.md:242-253) --
// rhetorical bullet lists, company-specific lists, and mutual-exclusivity violations. The first two
// are strings that are not TERMS at all, and every Connections tile must resolve by exact
// `lower(trim(term))` against a live term_definition row anyway
// (scripts/author-connections-boards.mjs:182-186) -- no variants, no fuzzy matching. Constraining the
// candidate universe to rows that already exist in the bank removes both failure classes BY
// CONSTRUCTION: a model given only real term/clue pairs and asked to answer with INDICES into that
// list is structurally incapable of naming a string that isn't a term. Only mutual-exclusivity
// violations can still occur, and those get structural checks below.
//
// TWO PROMPT RULES DELIBERATELY DIVERGE FROM THE SPIKE (buildProposalPrompt's rules 1 and 6, 17 Aug
// 2026): the spike's "no target, empty list is correct" framing and its "prefer not to reuse a
// number across groups" caution were both right for a riskier task -- inventing groups of free-text
// strings from raw PDF text, with no structural re-check afterwards. Here, every candidate is already
// a vetted content_items term and every proposed group is re-validated post-hoc by
// validateProposedGroup below, so that same conservatism only costs coverage (a live 44-term dry run
// returned just 3 groups, all of which passed validation -- the bottleneck was under-proposal, not
// over-rejection). Rule 1 now asks the model to work the whole list and propose everything it
// genuinely finds -- coverage-seeking, not quota-seeking, and still with no numeric target and no
// padding or invention allowed. Rule 6 now allows a term's number to recur across different groups in
// the same response, because this output is a draft candidate pool for an instructor to choose from,
// not a finished board -- board formation is a separate step that enforces 16 distinct tiles.

import { createHash } from 'node:crypto'
import { normaliseTermKey } from './term-dedup.mjs'

// Closed relation enum, copied VERBATIM from scripts/spike-connections-harvest.mjs:72 -- same reason
// that file gives: a fixed enum of four structural relations gives the model nothing to invent a
// relation with, the way an open-ended "what do these have in common?" would.
export const RELATION_TYPES = ['constituents_of', 'stages_of', 'members_of_type', 'instances_of']

// Response schema, OpenAI strict-mode shape (translated for Gemini by llm-client.mjs's
// toGeminiSchema, same as every other schema in this repo). CRITICAL DIFFERENCE FROM THE SPIKE:
// members are `member_indices: integer[]` -- indices into the `terms` array this prompt was built
// from -- never free-text member strings. The model cannot emit a string that fails to resolve to a
// content_items row, because it never emits a string for a member at all.
export const PROPOSAL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['groups'],
  properties: {
    groups: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'relation_type', 'member_indices'],
        properties: {
          label: { type: 'string' },
          relation_type: { type: 'string', enum: RELATION_TYPES },
          member_indices: { type: 'array', items: { type: 'integer' } },
        },
      },
    },
  },
}

/**
 * Build the proposal prompt. `terms` is `[{ index, term, clue }]` -- the full candidate universe for
 * one subject/course, already screened by the caller (live, unambiguous, non-Connections-tile
 * term_definition rows). Pure string-building, no I/O.
 */
export function buildProposalPrompt({ subject, terms }) {
  const termList = terms.map((t) => `${t.index}: ${t.term} -- ${t.clue}`).join('\n')
  return `You are proposing CONNECTIONS-STYLE TAXONOMIC GROUPS for a university course, subject "${subject}". A group is a labelled set of exactly 4 terms that share one named relationship -- the same shape as the NYT "Connections" puzzle, except every member here must be one of the terms listed below, referenced BY ITS NUMBER.

Below is the COMPLETE candidate universe -- every term this course's material has a vetted, already-written clue for. You may build a group ONLY from terms in this list, and you must refer to each member by its number, never by writing the term out.

${termList}

A relation is a named set whose members belong together. Exactly four kinds count:
- "constituents_of": the named parts of one framework or model.
- "stages_of": the named, ordered steps of one process or lifecycle.
- "members_of_type": several named things of the same kind (e.g. several service models, several deployment models, several consensus mechanisms).
- "instances_of": named concrete examples of one general category.

Rules, all of which matter more than returning something:
1. Work comprehensively through the list above across ALL topics and subfields present in the course material (e.g. Cloud, Blockchain, Artificial Intelligence, Machine Learning, Technology Adoption, Lean/Agile). Identify multiple coherent groups across these different areas so instructors have rich candidate options to construct complete boards. Aim to propose as many genuine, high-quality groups as the material supports (ideally 6 to 12 distinct candidate groups across the different topics).
2. A group needs EXACTLY 4 members, all chosen from the numbered list above by their number. If you can only find three genuine siblings, DO NOT list the group and DO NOT invent or pad with a fourth. A three-member group is a discard, not a problem to solve.
3. Every member must be referenced by its number from the list above. Never write out a term as free text in "member_indices" -- that field is numbers only.
4. Members of one group must be MUTUALLY EXCLUSIVE SIBLINGS at the same level -- never a parent and its own child (e.g. never group "Clustering" together with "Hierarchical Clustering", which is a kind of clustering -- a student could not tell which group either belongs in).
5. Do not group terms that are related only by grammar or word shape (all start with the same prefix, all end in "-ing"). The grouping must reflect a real relationship the course teaches, not a surface pattern.
6. WITHIN one group, the 4 members must still be 4 distinct numbers -- that never changes. Reusing a term's number ACROSS different groups in the same response is ALLOWED and welcome where genuine, but do NOT propose multiple permutations or slight variations of the same 4 or 5 terms. Each proposed group must represent a DISTINCT topic, model, or conceptual grouping (e.g. one for adopter categories, one for AI paradigms, one for blockchain, one for agile). Overlapping, alternative groupings across genuine conceptual boundaries are a feature, not a defect.

For each group you DO propose, give:
- "label": what the set is, at most 6 words (e.g. "Cloud service models", "Stages of design thinking").
- "relation_type": one of the four kinds above.
- "member_indices": the 4 member numbers, from the list above.`
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Whole-word containment: true when `needle` appears as a complete word or word-phrase inside
// `haystack`, not merely as a run of the same characters. \b boundaries mean "data" matches the
// standalone word in "Big Data" but not the same four letters buried inside "Metadata" or
// "Database" (no boundary between the preceding letters and "data" in either).
//
// DELIBERATE CALL, asked for explicitly: "Data" vs "Big Data" DOES trip this check under whole-word
// matching, and that is the CORRECT outcome, not a false positive the boundary is meant to suppress.
// "Big Data" genuinely is a kind of data -- the exact parent/child shape "Clustering"/"Hierarchical
// Clustering" exists to catch, just with a different pair of words. The word-boundary requirement
// exists to stop a same-LETTERS-different-WORD false hit (e.g. "data" as a substring of the unrelated
// word "database"), not to exempt a genuine whole-word parent/child pair from rejection.
function containsWholeWord(haystack, needle) {
  if (!haystack || !needle) return false
  return new RegExp(`\\b${escapeRegExp(needle)}\\b`, 'i').test(haystack)
}

/**
 * Validate ONE proposed group against the term universe it was proposed from. Returns an array of
 * human-readable problem strings; empty means the group passes every structural check. Deliberately
 * returns problems rather than throwing -- same return-don't-throw convention as
 * scripts/lib/connections-plan.mjs's validateCuratedBoardShape -- so a caller can report every
 * rejected group's reasons in one pass instead of stopping at the first one.
 *
 * `termsByIndex` is a Map(index -> { index, term, clue }), the same universe buildProposalPrompt was
 * given, keyed the same way.
 */
export function validateProposedGroup(group, termsByIndex) {
  const problems = []

  if (!group || typeof group !== 'object') return ['group is not an object']

  const label = typeof group.label === 'string' ? group.label.trim() : ''
  if (!label) problems.push('group has no label')

  if (group.relation_type !== undefined && !RELATION_TYPES.includes(group.relation_type)) {
    problems.push(`relation_type "${group.relation_type}" is not one of ${RELATION_TYPES.join(', ')}`)
  }

  if (!Array.isArray(group.member_indices)) {
    problems.push('"member_indices" is not an array')
    return problems
  }

  // Check 2: every index valid and in range. Reported precisely, before de-duplication, so a bad
  // index doesn't get silently absorbed into a dedup count.
  const resolvedIndices = []
  for (const idx of group.member_indices) {
    if (!termsByIndex.has(idx)) {
      problems.push(`member_indices contains ${JSON.stringify(idx)}, which is not a valid index into the supplied term list`)
      continue
    }
    resolvedIndices.push(idx)
  }
  if (problems.some((p) => p.includes('is not a valid index'))) return problems

  // Check 1: exactly 4 members after de-duplication -- reject, never repair. A model that names the
  // same index twice does not get "completed" back to 4 by counting the duplicate twice.
  const uniqueIndices = [...new Set(resolvedIndices)]
  if (uniqueIndices.length !== 4) {
    problems.push(`has ${uniqueIndices.length} distinct member(s) after de-duplication, expected exactly 4`)
    return problems
  }

  const members = uniqueIndices.map((i) => termsByIndex.get(i))

  // Check 3: substring containment (mutual-exclusivity violation, e.g. "Clustering" inside
  // "Hierarchical Clustering") -- whole-word, not naive `includes`. See containsWholeWord's own
  // comment for the "Data"/"Big Data" case and why it is deliberately still caught.
  for (let i = 0; i < members.length; i++) {
    for (let j = 0; j < members.length; j++) {
      if (i === j) continue
      if (containsWholeWord(members[j].term, members[i].term)) {
        problems.push(`"${members[i].term}" is a whole-word substring of "${members[j].term}" -- not mutually exclusive siblings`)
      }
    }
  }

  // Check 4: term-in-clue parent/child. This signal exists only because we propose from rows that
  // carry clues -- if the deck defines "K-Means" as "a clustering algorithm that...", the parent
  // term surfaces in the child's own clue even when the two term strings don't overlap.
  for (let i = 0; i < members.length; i++) {
    for (let j = 0; j < members.length; j++) {
      if (i === j) continue
      if (containsWholeWord(members[j].clue, members[i].term)) {
        problems.push(`"${members[i].term}" appears in "${members[j].term}"'s clue -- likely parent/child, not siblings`)
      }
    }
  }

  // Check 5: near-duplicate. Reuses scripts/lib/term-dedup.mjs's normaliseTermKey rather than
  // inventing a new similarity threshold -- it already exists for exactly this "same concept,
  // different casing/parenthetical/pluralisation" problem (build-term-mcq-spike.mjs's --from-json
  // screening path).
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      if (normaliseTermKey(members[i].term) === normaliseTermKey(members[j].term)) {
        problems.push(`"${members[i].term}" and "${members[j].term}" normalise to the same term key -- near-duplicate, not four distinct concepts`)
      }
    }
  }

  // Check 6: label sanity -- at most 6 words, and the label must not itself be one of the member
  // terms (a label that just repeats a member is not a category).
  if (label) {
    const wordCount = label.split(/\s+/).filter(Boolean).length
    if (wordCount > 6) problems.push(`label "${label}" is ${wordCount} word(s), expected at most 6`)
    const labelKey = normaliseTermKey(label)
    if (members.some((m) => normaliseTermKey(m.term) === labelKey)) {
      problems.push(`label "${label}" is itself one of the group's member terms`)
    }
  }

  // DELIBERATELY NOT IMPLEMENTED: shared-head-noun rejection (e.g. flagging a group because all 4
  // labels end in the same word, "Analytics"). That is exactly the shape of a GOOD taxonomy, not a
  // violation -- "Descriptive Analytics" / "Diagnostic Analytics" / "Predictive Analytics" /
  // "Prescriptive Analytics" share a head noun and are correct, mutually exclusive siblings. Adding
  // this check would reject the good answer along with the bad one. See DECISIONS.md "Connections
  // groups are proposed from content_items, not from the PDF, 17 Aug 2026".

  return problems
}

/**
 * Deterministic draft group id -- sha256 of a stable natural key, mirroring
 * scripts/lib/connections-plan.mjs's computeGroupId / scripts/lib/crossword-plan.mjs's
 * computeBoardId pattern (never an array position). A draft has no board slug to scope against (it
 * isn't linked to a board yet -- that's what makes it a draft), so the key is the member set itself:
 * `sortedContentItemIds` must already be sorted by the caller, same contract as
 * crossword-plan.mjs's computeBoardId. Deterministic on the member set means re-proposing the same
 * group after the next upload upserts the same row instead of minting a duplicate.
 */
export function computeDraftGroupId(subject, sortedContentItemIds) {
  return createHash('sha256')
    .update(`${subject}::connections-draft-group::${sortedContentItemIds.join(',')}`)
    .digest('hex')
    .slice(0, 32)
}
