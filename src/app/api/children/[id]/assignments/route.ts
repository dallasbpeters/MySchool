import { NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { canAccessStudent, getAuthUserWithProfile } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { assignments, student_assignments } from '@/lib/db/schema'

// Assignment completion status for one child.
// Replaces the browser-side student_assignments query in /parent/children.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { user, profile } = await getAuthUserWithProfile()

    if (!user || !profile) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const { id: childId } = await params

    // A student sees their own rows, a parent their children's, an admin all.
    const allowed = await canAccessStudent(
      { id: user.id, role: profile.role },
      childId,
    )
    if (!allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const rows = await db
      .select({
        assignment_id: student_assignments.assignment_id,
        completed: student_assignments.completed,
        completed_at: student_assignments.completed_at,
        assignments: {
          id: assignments.id,
          title: assignments.title,
          due_date: assignments.due_date,
        },
      })
      .from(student_assignments)
      .innerJoin(
        assignments,
        eq(assignments.id, student_assignments.assignment_id),
      )
      .where(eq(student_assignments.student_id, childId))

    return NextResponse.json({ assignments: rows })
  } catch (error: unknown) {
    console.error('Error in GET /api/children/[id]/assignments:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}
