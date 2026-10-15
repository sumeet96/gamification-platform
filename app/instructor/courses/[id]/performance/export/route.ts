import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import { getCoursePerformanceData } from '@/lib/instructor/student-performance'
import type { StudentPerformanceRow } from '@/lib/instructor/student-performance-stats'
import { validateReportingScope, formatIstDateTime, formatScopeLabel } from '@/lib/instructor/reporting-scope'
import { escapeCsvField, formatCsvMetadataLine } from '@/lib/instructor/csv-export'

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const instructor = await getCurrentInstructor()
  if (!instructor) {
    return new Response('Unauthorized', { status: 401 })
  }

  const { id } = await params
  const courseId = Number(id)
  if (!Number.isSafeInteger(courseId) || courseId <= 0) {
    return new Response('Invalid course ID', { status: 400 })
  }

  try {
    const { searchParams } = new URL(req.url)
    const validation = validateReportingScope(searchParams,courseId)
    if (!validation.valid) return new Response(validation.errors.join('; '),{status:400})
    const scope = validation.scope
    const data = await getCoursePerformanceData(courseId, instructor.id, scope)

    const basisLabel =
      scope.attemptBasis === 'first'
        ? 'First recorded response'
        : scope.attemptBasis === 'repeat'
          ? 'Repeat attempts only'
          : 'All attempts'

    const asOfTimestamp = data.asOf ?? scope.asOf
    const asOfIst = formatIstDateTime(asOfTimestamp)

    const metadataHeaderLines = [
      formatCsvMetadataLine('XLRI Course Performance Export'),
      formatCsvMetadataLine('Course ID',courseId),
      formatCsvMetadataLine('Course Name',data.courseName),
      formatCsvMetadataLine('Scope',formatScopeLabel(data.scope ?? scope)),
      formatCsvMetadataLine('From (inclusive)',scope.from ?? 'Unbounded'),
      formatCsvMetadataLine('To (exclusive)',scope.to ?? 'Unbounded'),
      formatCsvMetadataLine('Attempt Basis',basisLabel),
      formatCsvMetadataLine('Section Scope',scope.section ?? 'All sections'),
      formatCsvMetadataLine('Game Format',scope.gameType ?? 'All gameplay; Quiz learning evidence'),
      formatCsvMetadataLine('Release ID',scope.releaseId ?? 'All represented releases'),
      formatCsvMetadataLine('Unscored responses excluded',data.scopedUnscoredAnswers ?? 0),
      formatCsvMetadataLine('Unsubmitted Match pair records excluded',data.unsubmittedMatchPairCount ?? 0),
      formatCsvMetadataLine('Course events unresolved against current roster',data.excludedEventCount ?? 0),
      formatCsvMetadataLine('Event records with unknown release',data.unknownReleaseEventCount ?? 0),
      formatCsvMetadataLine('Current context','Roster, account linkage, names, sections and timer configuration are current at generation; they are not reconstructed at Evidence As-Of.'),
      formatCsvMetadataLine('Evidence As-Of',`${asOfTimestamp} (${asOfIst} IST)`),
      formatCsvMetadataLine('Metric Version',data.metricVersion ?? scope.metricVersion),
      formatCsvMetadataLine('Generated',new Date().toISOString()),
    ]

    const headers = [
      'Roll Number',
      'Full Name',
      'Section',
      'Current Timer Configuration',
      'Claim Status',
      'Scoped Evaluated',
      'Scoped Correct',
      'Accuracy (%)',
      'Gameplay Answer Events (all bases)',
      'Unique Items Explored',
      'First-Attempt Accuracy (%)',
      'First Evaluated',
      'First Correct',
      'Unscored Responses',
      'Boards Completed',
      'Recorded Game Points',
      'Last Active (IST)',
    ]

    const rows = data.students.map((s: StudentPerformanceRow) => {
      const lastActiveFormatted = s.lastActiveAt
        ? `${formatIstDateTime(s.lastActiveAt)} IST`
        : 'Never'

      const timerArmDisplay =
        s.timerArm === 'time-tight'
          ? 'time-tight'
          : s.timerArm === 'time-off'
            ? 'time-off'
            : 'unconfigured'

      const scopedEvaluated = s.scopedQuestionsAttempted ?? 0
      const scopedCorrect = s.scopedCorrectCount ?? 0
      const scopedAccuracyDisplay = scopedEvaluated > 0 && s.accuracyPct !== null ? `${s.accuracyPct}%` : 'N/A'
      const firstAttemptAccuracyDisplay =
        s.firstAttemptAccuracyPct !== null && s.firstAttemptAccuracyPct !== undefined
          ? `${s.firstAttemptAccuracyPct}%`
          : 'N/A'

      return [
        escapeCsvField(s.rollNumber),
        escapeCsvField(s.name),
        escapeCsvField(s.section),
        escapeCsvField(timerArmDisplay),
        escapeCsvField(s.claimed ? 'Claimed' : 'Unclaimed'),
        escapeCsvField(scopedEvaluated),
        escapeCsvField(scopedCorrect),
        escapeCsvField(scopedAccuracyDisplay),
        escapeCsvField(s.questionsAttempted),
        escapeCsvField(s.uniqueQuestionsSeen),
        escapeCsvField(firstAttemptAccuracyDisplay),
        escapeCsvField(s.firstAttemptCount ?? 0),
        escapeCsvField(s.firstAttemptCorrectCount ?? 0),
        escapeCsvField(s.scopedUnscoredCount ?? 0),
        escapeCsvField(s.boardsCompleted),
        escapeCsvField(s.netPoints),
        escapeCsvField(lastActiveFormatted),
      ].join(',')
    })

    const csvContent = [...metadataHeaderLines, headers.join(','), ...rows].join('\r\n')

    return new Response(csvContent, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="course-${courseId}-student-activity-${new Date().toISOString().slice(0, 10)}.csv"`,
        'Cache-Control': 'no-store, max-age=0',
      },
    })
  } catch (err) {
    console.error('Error generating CSV export', err)
    if (err instanceof Error && /Section is not|Release is not/.test(err.message)) return new Response(err.message,{status:400})
    if (err instanceof Error && err.message === 'Forbidden') return new Response('Forbidden',{status:403})
    return new Response('Internal Server Error', { status: 500 })
  }
}
