'use server'

import { s3Client } from '@/lib/storage/s3'
import { PutObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import { randomBytes } from 'crypto'
import { revalidatePath } from 'next/cache'

export async function createUploadSession(courseId: number, courseJoinCode: string, filename: string, title: string, kind: string = 'pdf') {
  const instructor = await getCurrentInstructor()
  if (!instructor) throw new Error('Unauthorized')

  const sql = getSql()
  if (!sql) throw new Error('DB not configured')

  // SEC FIX 1: Verify the instructor actually owns this course
  const [course] = await sql`select id from courses where id = ${courseId} and instructor_id = ${instructor.id}`
  if (!course) throw new Error('Forbidden: You do not own this course.')

  // Generate a unique ID for this source
  const sourceId = 'src_' + randomBytes(8).toString('hex')
  const bucketName = 'lectures'
  
  // SEC FIX 2: Sanitize join code to prevent S3 path traversal attacks
  const safeJoinCode = courseJoinCode.replace(/[^a-zA-Z0-9_-]/g, '')
  const extension = kind === 'vault_snapshot' ? 'zip' : 'pdf'
  const objectKey = `${safeJoinCode}/${sourceId}.${extension}`

  // 1. Record the intent to upload in the DB
  await sql`
    insert into sources (id, subject, title, filename, uploaded_by, status, course_id, kind)
    values (${sourceId}, ${safeJoinCode}, ${title}, ${filename}, ${instructor.id}, 'pending', ${courseId}, ${kind})
  `

  // 2. Generate the S3 Pre-signed URL
  const command = new PutObjectCommand({
    Bucket: bucketName,
    Key: objectKey,
    ContentType: kind === 'vault_snapshot' ? 'application/zip' : 'application/pdf',
  })

  // URL valid for 5 minutes
  const uploadUrl = await getSignedUrl(s3Client, command, { expiresIn: 300 })

  return { sourceId, uploadUrl, objectKey }
}

export async function confirmUpload(sourceId: string, courseId: number) {
  const instructor = await getCurrentInstructor()
  if (!instructor) throw new Error('Unauthorized')

  const sql = getSql()
  if (!sql) throw new Error('DB not configured')

  // SEC FIX 1: Verify the instructor actually owns this course
  const [course] = await sql`select id, join_code from courses where id = ${courseId} and instructor_id = ${instructor.id}`
  if (!course) throw new Error('Forbidden')
  
  const [source] = await sql`select kind from sources where id = ${sourceId} and course_id = ${courseId}`
  if (!source) throw new Error('Source not found')

  const safeJoinCode = course.join_code.replace(/[^a-zA-Z0-9_-]/g, '')
  const extension = source.kind === 'vault_snapshot' ? 'zip' : 'pdf'
  const objectKey = `${safeJoinCode}/${sourceId}.${extension}`

  // SEC FIX 3: Don't blindly trust the client. Verify the file actually exists in S3.
  try {
    await s3Client.send(new HeadObjectCommand({ Bucket: 'lectures', Key: objectKey }))
  } catch (e) {
    throw new Error('Verification failed: File not found in storage bucket.')
  }

  // SEC FIX 4: Strict state transition checking
  await sql`
    update sources 
    set status = 'processing' 
    where id = ${sourceId} 
      and uploaded_by = ${instructor.id}
      and status = 'pending'
  `

  // 4. Trigger the AI Pipeline (Neon Compute Function)
  // We use fetch in a fire-and-forget way, but Next.js server actions wait for fetches unless wrapped in waitUntil or without awaiting.
  // We will await the initial trigger which returns 200 immediately.
  const fnUrl = process.env.CONTENTPROCESSOR_URL || 'http://localhost:4000/process'
  // Deliberately NOT SESSION_SECRET. That is the cookie-signing key; sending it to
  // another service on every upload put session forgery one leaked log line away.
  // This token is the pipeline's own credential and rotates independently.
  try {
    await fetch(fnUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.CONTENTPROCESSOR_TOKEN || ''}`
      },
      body: JSON.stringify({ sourceId })
    })
  } catch(e) {
    console.error('Failed to trigger AI pipeline', e)
    // We do not throw here, so the user sees the upload as successful. 
    // They will just see it stuck in processing if it failed.
  }

  revalidatePath(`/instructor/courses/${courseId}`)
  return { success: true }
}
