import { NextRequest, NextResponse } from 'next/server'
import { asc, desc, eq, inArray, isNotNull } from 'drizzle-orm'
import { validateAuth } from '@/lib/auth/session-middleware'
import { db } from '@/lib/db'
import {
  assignments,
  notes,
  profiles,
  recommendations,
  student_assignments,
} from '@/lib/db/schema'

// Replaces the admin_get_student_assignments RPC plus the assignments lookup.
// Callers must check access to studentId first.
async function getStudentAssignments(studentId: string) {
  try {
    const studentAssignmentData = await db
      .select({
        assignment_id: student_assignments.assignment_id,
        student_id: student_assignments.student_id,
        completed: student_assignments.completed,
        completed_at: student_assignments.completed_at,
        instance_date: student_assignments.instance_date,
      })
      .from(student_assignments)
      .where(eq(student_assignments.student_id, studentId))

    if (!studentAssignmentData.length) {
      return { data: [], error: null }
    }

    const studentAssignmentIds = studentAssignmentData.map(
      (sa) => sa.assignment_id,
    )

    const result = await db
      .select()
      .from(assignments)
      .where(inArray(assignments.id, studentAssignmentIds))
      .orderBy(asc(assignments.due_date))

    // Merge completion status from student_assignments
    const assignmentsWithCompletion = result.map((assignment) => {
      const completion = studentAssignmentData.find(
        (sa) => sa.assignment_id === assignment.id,
      )
      return {
        ...assignment,
        completed: completion?.completed || false,
        completed_at: completion?.completed_at,
        instance_date: completion?.instance_date,
      }
    })

    return { data: assignmentsWithCompletion, error: null }
  } catch (error) {
    return { data: [], error }
  }
}

async function getStudentNotes(studentId: string) {
  try {
    const data = await db
      .select()
      .from(notes)
      .where(eq(notes.student_id, studentId))
      .orderBy(desc(notes.created_at))
    return { data, error: null }
  } catch (error) {
    return { data: [], error }
  }
}

async function getAllRecommendations() {
  try {
    const data = await db
      .select()
      .from(recommendations)
      .orderBy(desc(recommendations.created_at))
    return { data, error: null }
  } catch (error) {
    return { data: [], error }
  }
}

export async function GET(request: NextRequest) {
  try {
    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)

    if (authError || !user) {
      return NextResponse.json(
        {
          error: 'Authentication failed',
          user: null,
          assignments: [],
          children: [],
          recommendations: [],
          notes: [],
        },
        { status: 401 },
      )
    }

    const response = {
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
      },
      assignments: [],
      children: [],
      recommendations: [],
      recommendationCategories: [],
      notes: [],
      selectedChild: null,
    }

    // Get URL parameters
    const { searchParams } = new URL(request.url)
    const selectedChildId = searchParams.get('childId')

    try {
      if (user.role === 'admin') {
        // Admin: Get all students and their data
        try {
          const students = await db
            .select({
              id: profiles.id,
              name: profiles.name,
              email: profiles.email,
            })
            .from(profiles)
            .where(eq(profiles.role, 'student'))
            .orderBy(asc(profiles.name))

          response.children = students.map((student) => ({
            id: student.id,
            name: student.name,
            email:
              student.email ||
              `${student.name.toLowerCase().replace(/\s+/g, '.')}@student.local`,
          }))
        } catch (studentsError) {
          console.error('Error fetching students:', studentsError)
        }

        // Get data for first student or selected student
        const targetStudentId =
          selectedChildId ||
          (response.children.length > 0 ? response.children[0].id : null)

        if (targetStudentId) {
          response.selectedChild =
            response.children.find((child) => child.id === targetStudentId) ||
            response.children[0]

          // Fetch assignments, notes, and recommendations in parallel
          const [assignmentsResult, notesResult, recommendationsResult] =
            await Promise.allSettled([
              // Get assignments for student via student_assignments table
              getStudentAssignments(targetStudentId),

              getStudentNotes(targetStudentId),

              getAllRecommendations(),
            ])

          if (
            assignmentsResult.status === 'fulfilled' &&
            !assignmentsResult.value.error
          ) {
            response.assignments = assignmentsResult.value.data || []
          }

          if (notesResult.status === 'fulfilled' && !notesResult.value.error) {
            response.notes = notesResult.value.data || []
          }

          if (
            recommendationsResult.status === 'fulfilled' &&
            !recommendationsResult.value.error
          ) {
            response.recommendations = recommendationsResult.value.data || []
          }
        }
      } else if (user.role === 'parent') {
        // Parent: Get their children and data
        try {
          const children = await db
            .select({
              id: profiles.id,
              name: profiles.name,
              email: profiles.email,
            })
            .from(profiles)
            .where(eq(profiles.parent_id, user.id))
            .orderBy(asc(profiles.name))

          response.children = children.map((child) => ({
            id: child.id,
            name: child.name,
            email:
              child.email ||
              `${child.name.toLowerCase().replace(/\s+/g, '.')}@student.local`,
          }))
        } catch (childrenError) {
          console.error('Error fetching children:', childrenError)
        }

        // Get data for first child or selected child.
        // A parent may only select one of their own children.
        const ownsSelectedChild =
          !!selectedChildId &&
          response.children.some((child) => child.id === selectedChildId)
        const targetChildId = ownsSelectedChild
          ? selectedChildId
          : response.children.length > 0
            ? response.children[0].id
            : null

        if (targetChildId) {
          response.selectedChild =
            response.children.find((child) => child.id === targetChildId) ||
            response.children[0]

          // Fetch assignments, notes, and recommendations in parallel
          const [assignmentsResult, notesResult, recommendationsResult] =
            await Promise.allSettled([
              // Get assignments for child via student_assignments table
              getStudentAssignments(targetChildId),

              getStudentNotes(targetChildId),

              // For parent dashboard, show all recommendations (global)
              getAllRecommendations(),
            ])

          if (
            assignmentsResult.status === 'fulfilled' &&
            !assignmentsResult.value.error
          ) {
            response.assignments = assignmentsResult.value.data || []
          }

          if (notesResult.status === 'fulfilled' && !notesResult.value.error) {
            response.notes = notesResult.value.data || []
          }

          if (
            recommendationsResult.status === 'fulfilled' &&
            !recommendationsResult.value.error
          ) {
            response.recommendations = recommendationsResult.value.data || []
          }
        }
      } else {
        // Student: Get their own data
        const [assignmentsResult, notesResult, recommendationsResult] =
          await Promise.allSettled([
            // Get assignments for student via student_assignments table
            getStudentAssignments(user.id),

            getStudentNotes(user.id),

            getAllRecommendations(),
          ])

        if (
          assignmentsResult.status === 'fulfilled' &&
          !assignmentsResult.value.error
        ) {
          response.assignments = assignmentsResult.value.data || []
        }

        if (notesResult.status === 'fulfilled' && !notesResult.value.error) {
          response.notes = notesResult.value.data || []
        }

        if (
          recommendationsResult.status === 'fulfilled' &&
          !recommendationsResult.value.error
        ) {
          response.recommendations = recommendationsResult.value.data || []
        }
      }
      // Fetch recommendation categories
      const recCategories = await db
        .select({ category: recommendations.category })
        .from(recommendations)
        .where(isNotNull(recommendations.category))

      if (recCategories) {
        const uniqueCategories = [
          ...new Set(
            recCategories
              .map((r: { category: string }) => r.category)
              .filter((c: string) => c && c.trim()),
          ),
        ]
        response.recommendationCategories = uniqueCategories
      }
    } catch (dataError) {
      console.error('Error fetching dashboard data:', dataError)
      // Return partial data rather than failing completely
    }

    return NextResponse.json(response)
  } catch (error) {
    console.error('Dashboard API error:', error)
    return NextResponse.json(
      {
        error: 'Internal server error',
        user: null,
        assignments: [],
        children: [],
        recommendations: [],
        notes: [],
      },
      { status: 500 },
    )
  }
}
