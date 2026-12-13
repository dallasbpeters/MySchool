/**
 * Assignment completion toggle API endpoint
 * POST /api/assignments/[id]/toggle
 */

import { NextRequest, NextResponse } from 'next/server'
import { and, eq } from 'drizzle-orm'
import { getAuthUser, getProfile } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { assignments, profiles, student_assignments } from '@/lib/db/schema'
import { AssignmentToggleRequest, AssignmentToggleResponse } from '@/types/calendar-integration'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: assignmentId } = await params

    if (!assignmentId) {
      return NextResponse.json(
        { error: 'Assignment ID is required' },
        { status: 400 }
      )
    }

    const body: AssignmentToggleRequest = await request.json()

    if (typeof body.completed !== 'boolean') {
      return NextResponse.json(
        { error: 'completed field is required and must be a boolean' },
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

    // Get user profile to determine role
    const profile = await getProfile(user.id)

    if (!profile) {
      return NextResponse.json(
        { error: 'User profile not found' },
        { status: 403 }
      )
    }

    // Determine the target student ID for the assignment
    let targetStudentId = body.studentId

    // If no studentId provided in body, use current user if they're a student
    if (!targetStudentId) {
      if (profile.role === 'student') {
        targetStudentId = user.id
      } else {
        return NextResponse.json(
          { error: 'Student ID is required for parent/admin users' },
          { status: 400 }
        )
      }
    }

    // Verify access permissions
    if (profile.role === 'student') {
      // Students can only toggle their own assignments
      if (targetStudentId !== user.id) {
        return NextResponse.json(
          { error: 'Students can only toggle their own assignments' },
          { status: 403 }
        )
      }
    } else if (profile.role === 'parent') {
      // Parents can only toggle assignments for their children
      const [childProfile] = await db
        .select({ parent_id: profiles.parent_id })
        .from(profiles)
        .where(eq(profiles.id, targetStudentId))
        .limit(1)

      if (!childProfile || childProfile.parent_id !== user.id) {
        return NextResponse.json(
          { error: 'You can only toggle assignments for your children' },
          { status: 403 }
        )
      }
    } else if (profile.role !== 'admin') {
      // Unknown role. Row-level security used to hide every row from it.
      return NextResponse.json(
        { error: 'Assignment not found or student is not assigned to this assignment' },
        { status: 403 }
      )
    }
    // Admins can toggle assignments for any student (no additional check needed)

    // Verify the assignment exists and the target student is assigned to it.
    // The old `.single()` call rejected both zero rows and more than one row.
    let studentAssignmentRows
    try {
      studentAssignmentRows = await db
        .select({ id: student_assignments.id })
        .from(student_assignments)
        .where(
          and(
            eq(student_assignments.assignment_id, assignmentId),
            eq(student_assignments.student_id, targetStudentId)
          )
        )
        .limit(2)
    } catch (checkError) {
      console.error('Error checking assignment:', checkError)
      return NextResponse.json(
        { error: 'Failed to verify assignment access' },
        { status: 500 }
      )
    }

    if (studentAssignmentRows.length !== 1) {
      return NextResponse.json(
        { error: 'Assignment not found or student is not assigned to this assignment' },
        { status: 403 }
      )
    }

    // For recurring assignments, handle instance dates
    if (body.instanceDate) {
      console.log('TOGGLE API - Processing recurring assignment with instanceDate:', body.instanceDate)

      // Get the assignment to check if it's recurring
      const [assignment] = await db
        .select({ is_recurring: assignments.is_recurring })
        .from(assignments)
        .where(eq(assignments.id, assignmentId))
        .limit(1)

      console.log('TOGGLE API - Assignment query result:', {
        assignmentId,
        assignment,
        is_recurring: assignment?.is_recurring
      })

      if (!assignment) {
        console.error('TOGGLE API - Assignment not found:', assignmentId)
        return NextResponse.json(
          { error: 'Assignment not found' },
          { status: 404 }
        )
      }

      if (assignment.is_recurring) {
        console.log('TOGGLE API - Confirmed recurring assignment, treating as regular assignment for now')
        // Note: instance_completions column doesn't exist in current schema
        // For now, treat recurring assignments the same as regular assignments
        // using the student_assignments table
      } else {
        console.log('TOGGLE API - Assignment is not recurring')
      }
    }

    // For non-recurring assignments, update student_assignments table
    const completedAt = body.completed ? new Date() : null

    try {
      await db
        .update(student_assignments)
        .set({ completed: body.completed, completed_at: completedAt })
        .where(
          and(
            eq(student_assignments.assignment_id, assignmentId),
            eq(student_assignments.student_id, targetStudentId)
          )
        )
    } catch (updateError) {
      console.error('Error updating assignment completion:', updateError)
      return NextResponse.json(
        { error: 'Failed to update assignment completion' },
        { status: 500 }
      )
    }

    const response: AssignmentToggleResponse = {
      success: true,
      assignmentId,
      completed: body.completed,
      completedAt: completedAt ? completedAt.toISOString() : undefined
    }

    return NextResponse.json(response)

  } catch (error: unknown) {
    console.error('Error in POST /api/assignments/[id]/toggle:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
