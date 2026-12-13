import { and, eq, notInArray } from 'drizzle-orm'
import { db } from '@/lib/db'
import { student_assignments } from '@/lib/db/schema'

/**
 * Makes the students of an assignment equal to `studentIds`.
 * Students that stay keep their rows, so their completion is not lost.
 * Both statements run as one batch.
 */
export async function syncStudentAssignments(
  assignmentId: string,
  studentIds: string[],
) {
  const uniqueIds = [...new Set(studentIds)]
  const ofAssignment = eq(student_assignments.assignment_id, assignmentId)

  if (uniqueIds.length === 0) {
    await db.delete(student_assignments).where(ofAssignment)
    return
  }

  await db.batch([
    db
      .delete(student_assignments)
      .where(
        and(ofAssignment, notInArray(student_assignments.student_id, uniqueIds)),
      ),
    // A student that is already assigned hits the unique key and is skipped.
    db
      .insert(student_assignments)
      .values(
        uniqueIds.map((student_id) => ({
          assignment_id: assignmentId,
          student_id,
          completed: false,
        })),
      )
      .onConflictDoNothing(),
  ])
}
