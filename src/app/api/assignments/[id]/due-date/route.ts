import { NextRequest, NextResponse } from 'next/server'
import { and, eq, isNotNull } from 'drizzle-orm'
import { getAuthUser, getProfile } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { assignments } from '@/lib/db/schema'

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: assignmentId } = await params
    const { due_date } = await request.json()

    if (!assignmentId) {
      return NextResponse.json(
        { error: 'Assignment ID is required' },
        { status: 400 }
      )
    }

    if (!due_date) {
      return NextResponse.json(
        { error: 'Due date is required' },
        { status: 400 }
      )
    }

    // Get the current user
    const user = await getAuthUser()

    if (!user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      )
    }

    const profile = await getProfile(user.id)

    // First, get the assignment to check if it's recurring
    let originalAssignment
    try {
      const rows = await db
        .select({
          is_recurring: assignments.is_recurring,
          recurrence_pattern: assignments.recurrence_pattern,
          parent_id: assignments.parent_id,
        })
        .from(assignments)
        .where(eq(assignments.id, assignmentId))
        .limit(1)
      originalAssignment = rows[0]
    } catch (fetchError) {
      console.error('Error fetching assignment:', fetchError)
      return NextResponse.json(
        { error: 'Failed to fetch assignment details' },
        { status: 500 }
      )
    }

    if (!originalAssignment) {
      // The old `.single()` call reported a missing row as a fetch error
      return NextResponse.json(
        { error: 'Failed to fetch assignment details' },
        { status: 500 }
      )
    }

    // Only the owning parent or an admin may change the due date.
    // Row-level security used to make this update match no rows.
    if (profile?.role !== 'admin' && originalAssignment.parent_id !== user.id) {
      return NextResponse.json(
        { error: 'Assignment not found or no permission to update' },
        { status: 404 }
      )
    }

    let updatedAssignments: (typeof assignments.$inferSelect)[] = []

    if (originalAssignment.is_recurring && originalAssignment.recurrence_pattern) {
      // For recurring assignments, update all instances with the same parent_id and recurrence pattern
      let recurringAssignments
      try {
        recurringAssignments = await db
          .select({ id: assignments.id, due_date: assignments.due_date })
          .from(assignments)
          .where(
            and(
              eq(assignments.parent_id, originalAssignment.parent_id),
              eq(assignments.is_recurring, true),
              isNotNull(assignments.recurrence_pattern)
            )
          )
      } catch (recurringFetchError) {
        console.error('Error fetching recurring assignments:', recurringFetchError)
        return NextResponse.json(
          { error: 'Failed to fetch recurring assignments' },
          { status: 500 }
        )
      }

      if (recurringAssignments.length > 0) {
        // Calculate the date difference between original due date and new due date
        const originalDate = new Date(recurringAssignments.find((a) => a.id === assignmentId)?.due_date || due_date)
        const newDate = new Date(due_date)
        const daysDifference = Math.round((newDate.getTime() - originalDate.getTime()) / (1000 * 60 * 60 * 24))

        // Update all recurring instances by the same date difference
        const updatePromises = recurringAssignments.map(async (assignment) => {
          const currentDate = new Date(assignment.due_date)
          const adjustedDate = new Date(currentDate.getTime() + (daysDifference * 24 * 60 * 60 * 1000))
          const adjustedDateString = adjustedDate.toISOString().split('T')[0]

          return db
            .update(assignments)
            .set({ due_date: adjustedDateString })
            .where(eq(assignments.id, assignment.id))
            .returning()
        })

        try {
          const results = await Promise.all(updatePromises)
          updatedAssignments = results.flat()
        } catch (errors) {
          console.error('Error updating some recurring assignments:', errors)
          return NextResponse.json(
            { error: 'Failed to update some recurring assignments' },
            { status: 500 }
          )
        }
      }
    } else {
      // For non-recurring assignments, update only the specific assignment
      try {
        updatedAssignments = await db
          .update(assignments)
          .set({ due_date })
          .where(eq(assignments.id, assignmentId))
          .returning()
      } catch (updateError) {
        console.error('Error updating assignment due date:', updateError)
        return NextResponse.json(
          { error: 'Failed to update assignment due date' },
          { status: 500 }
        )
      }
    }

    if (updatedAssignments.length === 0) {
      return NextResponse.json(
        { error: 'Assignment not found or no permission to update' },
        { status: 404 }
      )
    }

    const message = originalAssignment.is_recurring
      ? `Updated ${updatedAssignments.length} recurring assignment instances`
      : 'Assignment due date updated successfully'

    return NextResponse.json({
      success: true,
      assignments: updatedAssignments,
      count: updatedAssignments.length,
      message
    })
  } catch (error: unknown) {
    console.error('Error in PATCH /api/assignments/[id]/due-date:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
