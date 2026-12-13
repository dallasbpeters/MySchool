import { NextResponse } from 'next/server'
import { and, eq, gte, lt } from 'drizzle-orm'
import { getAuthUser, getProfile } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { assignments, profiles, student_assignments } from '@/lib/db/schema'

export async function GET() {
  try {
    const user = await getAuthUser()

    if (!user) {
      return NextResponse.json({ notifications: [], count: 0 })
    }

    // Get user profile to determine role
    const profile = await getProfile(user.id)

    if (!profile) {
      return NextResponse.json({ notifications: [], count: 0 })
    }

    const notifications: Array<{
      id: string
      title: string
      message: string
      type: string
      href: string
      created_at: string
      read?: boolean
    }> = []
    const now = new Date()

    // due_date is a date column ('YYYY-MM-DD'), so compare with date strings
    const toDateString = (value: Date) => value.toISOString().slice(0, 10)

    if (profile.role === 'student') {
      // For students: check overdue assignments
      const parentId = profile.parent_id

      // Assignments of this student's parent that are assigned to the student.
      // One entry per assignment, with the student's first completion row.
      const getStudentAssignments = async (
        ownerId: string,
        dueDateFilter: ReturnType<typeof and>,
      ) => {
        const rows = await db
          .select({
            id: assignments.id,
            title: assignments.title,
            due_date: assignments.due_date,
            completed: student_assignments.completed,
          })
          .from(assignments)
          .innerJoin(
            student_assignments,
            eq(student_assignments.assignment_id, assignments.id),
          )
          .where(
            and(
              eq(assignments.parent_id, ownerId),
              eq(student_assignments.student_id, user.id),
              dueDateFilter,
            ),
          )

        const byAssignment = new Map<string, (typeof rows)[number]>()
        rows.forEach((row) => {
          if (!byAssignment.has(row.id)) byAssignment.set(row.id, row)
        })
        return [...byAssignment.values()]
      }

      if (parentId) {
        const overdueAssignments = await getStudentAssignments(
          parentId,
          lt(assignments.due_date, toDateString(now)),
        )

        overdueAssignments.forEach((assignment) => {
          if (!assignment.completed) {
            notifications.push({
              id: `overdue-${assignment.id}`,
              type: 'overdue',
              title: 'Overdue Assignment',
              message: `${assignment.title} is overdue`,
              href: '/student',
              created_at: assignment.due_date,
            })
          }
        })
      }

      // Check assignments due today
      const today = new Date()
      today.setHours(0, 0, 0, 0)
      const tomorrow = new Date(today)
      tomorrow.setDate(today.getDate() + 1)

      if (parentId) {
        const todayAssignments = await getStudentAssignments(
          parentId,
          and(
            gte(assignments.due_date, toDateString(today)),
            lt(assignments.due_date, toDateString(tomorrow)),
          ),
        )

        todayAssignments.forEach((assignment) => {
          if (!assignment.completed) {
            notifications.push({
              id: `due-today-${assignment.id}`,
              type: 'due-today',
              title: 'Assignment Due Today',
              message: `${assignment.title} is due today`,
              href: '/student',
              created_at: assignment.due_date,
            })
          }
        })
      }
    } else if (profile.role === 'parent') {
      // For parents: check children's overdue assignments
      const children = await db
        .select({ id: profiles.id, name: profiles.name })
        .from(profiles)
        .where(
          and(eq(profiles.parent_id, user.id), eq(profiles.role, 'student')),
        )

      if (children.length > 0) {
        // The parent's overdue assignments with every student completion row
        const rows = await db
          .select({
            id: assignments.id,
            title: assignments.title,
            due_date: assignments.due_date,
            student_id: student_assignments.student_id,
            completed: student_assignments.completed,
          })
          .from(assignments)
          .leftJoin(
            student_assignments,
            eq(student_assignments.assignment_id, assignments.id),
          )
          .where(
            and(
              eq(assignments.parent_id, user.id),
              lt(assignments.due_date, toDateString(now)),
            ),
          )

        const overdueAssignments = new Map<
          string,
          {
            id: string
            title: string
            due_date: string
            student_assignments: Array<{
              student_id: string
              completed: boolean | null
            }>
          }
        >()
        rows.forEach((row) => {
          let assignment = overdueAssignments.get(row.id)
          if (!assignment) {
            assignment = {
              id: row.id,
              title: row.title,
              due_date: row.due_date,
              student_assignments: [],
            }
            overdueAssignments.set(row.id, assignment)
          }
          if (row.student_id) {
            assignment.student_assignments.push({
              student_id: row.student_id,
              completed: row.completed,
            })
          }
        })

        for (const child of children) {
          overdueAssignments.forEach((assignment) => {
            const completion = assignment.student_assignments.find(
              (sa) => sa.student_id === child.id,
            )

            if (!completion?.completed) {
              notifications.push({
                id: `child-overdue-${child.id}-${assignment.id}`,
                type: 'child-overdue',
                title: 'Child has Overdue Assignment',
                message: `${child.name} has an overdue assignment: ${assignment.title}`,
                href: '/parent/children',
                created_at: assignment.due_date,
              })
            }
          })
        }
      }
    }

    // Sort by most urgent first (overdue, then due today, then by date)
    notifications.sort((a, b) => {
      const typeOrder = { overdue: 0, 'child-overdue': 1, 'due-today': 2 }
      const aOrder = typeOrder[a.type as keyof typeof typeOrder] ?? 3
      const bOrder = typeOrder[b.type as keyof typeof typeOrder] ?? 3

      if (aOrder !== bOrder) return aOrder - bOrder
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    })

    // Limit to most recent 10 notifications
    const limitedNotifications = notifications.slice(0, 10)

    return NextResponse.json({
      notifications: limitedNotifications,
      count: notifications.length,
    })
  } catch (error: unknown) {
    console.error('API error:', error)

    return NextResponse.json({ notifications: [], count: 0 })
  }
}
