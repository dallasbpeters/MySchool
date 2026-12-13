import { NextRequest, NextResponse } from 'next/server'
import { asc, desc, eq, inArray } from 'drizzle-orm'
import { validateAuth } from '@/lib/auth/session-middleware'
import { getProfile } from '@/lib/auth/server'
import { db } from '@/lib/db'
import {
  assignments,
  notes,
  recommendations,
  student_assignments,
} from '@/lib/db/schema'

export async function GET(request: NextRequest) {
  try {
    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)

    if (authError || !user) {
      return NextResponse.json(
        {
          error: 'Authentication failed',
          assignments: [],
          recommendations: [],
          notes: [],
        },
        { status: 401 },
      )
    }

    // Get child ID from query params
    const { searchParams } = new URL(request.url)
    const childId = searchParams.get('childId')

    if (!childId) {
      return NextResponse.json(
        { error: 'Child ID is required' },
        { status: 400 },
      )
    }

    // Verify user has access to this child
    let hasAccess = false
    if (user.role === 'admin') {
      hasAccess = true
    } else if (user.role === 'parent') {
      const child = await getProfile(childId)

      hasAccess = child?.parent_id === user.id
    } else if (user.role === 'student') {
      hasAccess = user.id === childId
    }

    if (!hasAccess) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }

    const response = {
      assignments: [],
      recommendations: [],
      notes: [],
    }

    try {
      // Fetch all data in parallel for efficiency
      const [assignmentsResult, notesResult, recommendationsResult] =
        await Promise.allSettled([
          // Get assignments for child via student_assignments table
          (async () => {
            try {
              // Replaces the admin_get_student_assignments RPC.
              // Access to childId was checked above.
              const studentAssignmentData = await db
                .select({
                  assignment_id: student_assignments.assignment_id,
                  student_id: student_assignments.student_id,
                  completed: student_assignments.completed,
                  completed_at: student_assignments.completed_at,
                  instance_date: student_assignments.instance_date,
                })
                .from(student_assignments)
                .where(eq(student_assignments.student_id, childId))

              if (!studentAssignmentData.length) {
                return { data: [], error: null }
              }

              const studentAssignmentIds = studentAssignmentData.map(
                (sa) => sa.assignment_id,
              )

              const assignmentRows = await db
                .select()
                .from(assignments)
                .where(inArray(assignments.id, studentAssignmentIds))
                .orderBy(asc(assignments.due_date))

              // Merge completion status from student_assignments
              const assignmentsWithCompletion = assignmentRows.map(assignment => {
                const completion = studentAssignmentData.find(
                  sa => sa.assignment_id === assignment.id
                )
                return {
                  ...assignment,
                  completed: completion?.completed || false,
                  completed_at: completion?.completed_at,
                  instance_date: completion?.instance_date
                }
              })

              return { data: assignmentsWithCompletion, error: null }
            } catch (error) {
              return { data: [], error }
            }
          })(),

          (async () => {
            try {
              const data = await db
                .select()
                .from(notes)
                .where(eq(notes.student_id, childId))
                .orderBy(desc(notes.created_at))
              return { data, error: null }
            } catch (error) {
              return { data: [], error }
            }
          })(),

          // Show all recommendations globally (no filtering by creator)
          (async () => {
            try {
              const data = await db
                .select()
                .from(recommendations)
                .orderBy(desc(recommendations.created_at))
              return { data, error: null }
            } catch (error) {
              return { data: [], error }
            }
          })(),
        ])

      if (
        assignmentsResult.status === 'fulfilled' &&
        !assignmentsResult.value.error
      ) {
        response.assignments = assignmentsResult.value.data || []
      } else if (assignmentsResult.status === 'rejected') {
        console.error('Error fetching assignments:', assignmentsResult.reason)
      }

      if (notesResult.status === 'fulfilled' && !notesResult.value.error) {
        response.notes = notesResult.value.data || []
      } else if (notesResult.status === 'rejected') {
        console.error('Error fetching notes:', notesResult.reason)
      }

      if (
        recommendationsResult.status === 'fulfilled' &&
        !recommendationsResult.value.error
      ) {
        response.recommendations = recommendationsResult.value.data || []
      } else if (recommendationsResult.status === 'rejected') {
        console.error(
          'Error fetching recommendations:',
          recommendationsResult.reason,
        )
      }
    } catch (dataError) {
      console.error('Error fetching child data:', dataError)
      // Return partial data rather than failing completely
    }

    return NextResponse.json(response)
  } catch (error) {
    console.error('Child data API error:', error)
    return NextResponse.json(
      {
        error: 'Internal server error',
        assignments: [],
        recommendations: [],
        notes: [],
      },
      { status: 500 },
    )
  }
}
