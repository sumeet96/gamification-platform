'use server'

import { revalidatePath } from 'next/cache'
import {
  publishContentRelease,
  reactivateContentRelease,
  setContentReleaseArchived,
  startContentRelease,
} from '@/lib/content/releases'

export type ReleaseActionResult = { success: true } | { success: false; error: string }

/**
 * The browser may submit any ids. `startContentRelease` is the authority for
 * instructor ownership, source membership, manifest persistence and the
 * course-level generation lease; this action is only the UI boundary.
 */
export async function startSelectedRelease(
  courseId: number,
  selectedSourceIds: string[],
): Promise<ReleaseActionResult> {
  try {
    await startContentRelease(courseId, selectedSourceIds)
    revalidatePath(`/instructor/courses/${courseId}`)
    return { success: true }
  } catch (error) {
    console.error('Unable to start selected content release', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Could not start this content release. Refresh and try again.',
    }
  }
}

/**
 * Publishing is intentionally delegated to the server helper. It must recheck
 * the instructor, candidate readiness, review state and release identity at
 * commit time; the client-side `canPublish` prop is only explanatory UI.
 */
export async function publishSelectedRelease(
  courseId: number,
  releaseId: string,
): Promise<ReleaseActionResult> {
  try {
    await publishContentRelease(courseId, releaseId)
    revalidatePath(`/instructor/courses/${courseId}`)
    return { success: true }
  } catch (error) {
    console.error('Unable to publish selected content release', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Could not publish this release. Refresh and try again.',
    }
  }
}

/**
 * Reactivates a previously published release and sets it as the active release.
 */
export async function reactivateSelectedRelease(
  courseId: number,
  releaseId: string,
): Promise<ReleaseActionResult> {
  try {
    await reactivateContentRelease(courseId, releaseId)
    revalidatePath(`/instructor/courses/${courseId}`)
    return { success: true }
  } catch (error) {
    console.error('Unable to reactivate selected content release', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Could not reactivate this release. Refresh and try again.',
    }
  }
}

/** Moves a terminal inactive release out of, or back into, the main list. */
export async function setReleaseArchivedAction(
  courseId: number,
  releaseId: string,
  archived: boolean,
): Promise<ReleaseActionResult> {
  try {
    await setContentReleaseArchived(courseId, releaseId, archived)
    revalidatePath(`/instructor/courses/${courseId}`)
    return { success: true }
  } catch (error) {
    console.error('Unable to update release archive state', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Could not update the release archive. Refresh and try again.',
    }
  }
}
