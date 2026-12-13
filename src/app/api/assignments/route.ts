import { NextRequest, NextResponse } from 'next/server'
import { and, asc, eq, getTableColumns, inArray, type SQL } from 'drizzle-orm'
import { validateAuth } from '@/lib/auth/session-middleware'
import { canAccessStudent } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { syncStudentAssignments } from '@/lib/db/assignments'
import { assignments, profiles, student_assignments } from '@/lib/db/schema'
import { publicError } from '@/lib/api-error'

type AssignmentRow = typeof assignments.$inferSelect & {
  parent_name?: string | null
}

// True when every id in `studentIds` is a child of `parentId`.
// Replaces the old row-level security check on student_assignments.
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function allChildrenOf(parentId: string, studentIds: unknown[]) {
  const uniqueIds = [...new Set(studentIds)]
  if (uniqueIds.length === 0) return true
  // A value that is not a uuid cannot be a child. It would also make the query fail.
  if (!uniqueIds.every((id) => typeof id === 'string' && UUID_PATTERN.test(id))) {
    return false
  }
  const rows = await db
    .select({ id: profiles.id })
    .from(profiles)
    .where(
      and(
        inArray(profiles.id, uniqueIds as string[]),
        eq(profiles.parent_id, parentId),
      ),
    )
  return rows.length === uniqueIds.length
}

export async function GET(request: NextRequest) {
  try {
    const url = new URL(request.url)
    const childId = url.searchParams.get('childId')

    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)
    
    if (authError || !user) {
      return NextResponse.json({ assignments: [], error: 'Authentication failed' })
    }

    // Determine which student to view as
    const studentId = childId || user.id

    // Viewing another student is allowed only for that student's parent or an admin
    if (
      childId &&
      !(await canAccessStudent({ id: user.id, role: user.role }, childId))
    ) {
      return NextResponse.json({
        assignments: [],
        error: 'Child not found or not authorized',
      })
    }

    // Get assignments based on context:
    // - Parent dashboard (no childId): Get ALL assignments created by parent
    // - Admin dashboard (no childId): Get ALL assignments from all parents
    // - Student view (childId provided or student user): Get only assigned assignments
    let assignmentsData: AssignmentRow[] = []

    try {
      if (user.role === 'admin' && !childId) {
        // Admin dashboard - show all assignments from all parents
        assignmentsData = await db
          .select({
            ...getTableColumns(assignments),
            parent_name: profiles.name,
          })
          .from(assignments)
          .leftJoin(profiles, eq(assignments.parent_id, profiles.id))
          .orderBy(asc(assignments.due_date))
      } else if (user.role === 'parent' && !childId) {
        // Parent dashboard - show all assignments they created
        assignmentsData = await db
          .select()
          .from(assignments)
          .where(eq(assignments.parent_id, user.id))
          .orderBy(asc(assignments.due_date))
      } else {
        // Student view - only show assignments assigned to specific student
        const studentAssignmentData = await db
          .select({ assignment_id: student_assignments.assignment_id })
          .from(student_assignments)
          .where(eq(student_assignments.student_id, studentId))

        if (studentAssignmentData.length > 0) {
          // Get the assignment IDs this student is assigned to
          const studentAssignmentIds = [
            ...new Set(studentAssignmentData.map((sa) => sa.assignment_id)),
          ]

          // Now fetch the actual assignments
          assignmentsData = await db
            .select()
            .from(assignments)
            .where(inArray(assignments.id, studentAssignmentIds))
            .orderBy(asc(assignments.due_date))
        }
      }
    } catch (assignmentsError: unknown) {
      return NextResponse.json({
        assignments: [],
        error: publicError('Request failed', assignmentsError),
      })
    }

    // Get completion status
    // Always fetch completions for the target student
    const completions = await db
      .select({
        assignment_id: student_assignments.assignment_id,
        completed: student_assignments.completed,
        completed_at: student_assignments.completed_at,
        instance_date: student_assignments.instance_date,
      })
      .from(student_assignments)
      .where(eq(student_assignments.student_id, studentId))

    // Get all student assignments for these assignments to find assigned children.
    // Admins see every student, parents see their own children, students see themselves.
    const assignmentIds = assignmentsData.map((a) => a.id)
    const visibleStudents: SQL | undefined =
      user.role === 'admin'
        ? undefined
        : user.role === 'parent'
          ? eq(profiles.parent_id, user.id)
          : eq(student_assignments.student_id, user.id)
    const allStudentAssignments =
      assignmentIds.length > 0
        ? await db
            .select({
              assignment_id: student_assignments.assignment_id,
              student_id: student_assignments.student_id,
              name: profiles.name,
              role: profiles.role,
            })
            .from(student_assignments)
            .innerJoin(profiles, eq(student_assignments.student_id, profiles.id))
            .where(
              and(
                inArray(student_assignments.assignment_id, assignmentIds),
                visibleStudents,
              ),
            )
        : []

    // Create maps for completion and assigned children
    // For recurring assignments, we need to group completions by assignment_id
    const completionMap = new Map()
    const instanceCompletionMap = new Map()

    completions.forEach(
      (c) => {
        if (c.instance_date) {
          // Recurring assignment instance
          if (!instanceCompletionMap.has(c.assignment_id)) {
            instanceCompletionMap.set(c.assignment_id, new Map())
          }
          instanceCompletionMap.get(c.assignment_id).set(c.instance_date, c)
        } else {
          // Regular assignment
          completionMap.set(c.assignment_id, c)
        }
      },
    )

    const assignedChildrenMap = new Map()
    allStudentAssignments.forEach(
      (sa) => {
        // Skip if we find parents in student_assignments (this shouldn't happen)

        // Only include actual students (role = 'student'), not parents
        if (sa.role === 'student') {
          if (!assignedChildrenMap.has(sa.assignment_id)) {
            assignedChildrenMap.set(sa.assignment_id, [])
          }
          assignedChildrenMap.get(sa.assignment_id).push(sa.name)
        }
      },
    )

    const assignmentsWithCompletion =
      assignmentsData.map((a) => {
        const completion = completionMap.get(a.id)
        const instanceCompletions = instanceCompletionMap.get(a.id)

        const result = {
          ...a,
          links: Array.isArray(a.links) ? a.links : [],
          completed: completion?.completed || false,
          completed_at: completion?.completed_at,
          assigned_children: assignedChildrenMap.get(a.id) || [],
          // Add instance completions for recurring assignments
          instance_completions: instanceCompletions
            ? Object.fromEntries(instanceCompletions)
            : {},
        }

        return result
      })

    return NextResponse.json(
      {
        assignments: assignmentsWithCompletion,
        profile: { role: user.role }, // Return minimal profile data for compatibility
      },
      {
        headers: {
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          Pragma: 'no-cache',
          Expires: '0',
        },
      },
    )
  } catch {
    return NextResponse.json({
      assignments: [],
      error: 'Internal server error',
    })
  }
}

export async function POST(request: NextRequest) {
  try {
    const {
      title,
      content,
      links,
      due_date,
      category,
      selectedChildren,
      is_recurring,
      recurrence_pattern,
      recurrence_end_date,
    } = await request.json()

    if (!title?.trim()) {
      return NextResponse.json(
        { error: 'Assignment title is required' },
        { status: 400 },
      )
    }

    if (!selectedChildren || selectedChildren.length === 0) {
      return NextResponse.json(
        { error: 'Please select at least one child for this assignment' },
        { status: 400 },
      )
    }

    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)
    
    if (authError || !user) {
      return NextResponse.json(
        { error: 'You must be logged in to create assignments' },
        { status: 401 },
      )
    }

    // Only parents and admins may create assignments
    if (user.role !== 'parent' && user.role !== 'admin') {
      return NextResponse.json(
        { error: 'You do not have permission to create assignments' },
        { status: 403 },
      )
    }

    // Parents may assign only to their own children
    if (
      !Array.isArray(selectedChildren) ||
      (user.role !== 'admin' &&
        !(await allChildrenOf(user.id, selectedChildren)))
    ) {
      return NextResponse.json(
        { error: 'You can only assign to your own children' },
        { status: 403 },
      )
    }

    // Create the assignment - ensure dates are properly formatted
    const parsedDueDate = due_date
      ? new Date(due_date).toISOString().split('T')[0]
      : null
    const parsedRecurrenceEndDate =
      is_recurring && recurrence_end_date
        ? new Date(recurrence_end_date).toISOString().split('T')[0]
        : null

    let assignmentData: typeof assignments.$inferSelect | undefined
    try {
      const inserted = await db
        .insert(assignments)
        .values({
          parent_id: user.id,
          title: title.trim(),
          content: content,
          links: links || [],
          // A missing due date fails the NOT NULL check, as it did before
          due_date: parsedDueDate as string,
          category: category || '',
          is_recurring: is_recurring || false,
          recurrence_pattern: is_recurring ? recurrence_pattern : null,
          recurrence_end_date: parsedRecurrenceEndDate,
          next_due_date: is_recurring ? parsedDueDate : null,
        })
        .returning()
      assignmentData = inserted[0]
    } catch (assignmentError: unknown) {
      return NextResponse.json(
        {
          error: publicError('Failed to create assignment', assignmentError),
        },
        { status: 500 },
      )
    }

    if (!assignmentData) {
      return NextResponse.json(
        { error: 'Assignment creation failed' },
        { status: 500 },
      )
    }

    // Create student assignments for selected children
    if (selectedChildren.length > 0) {
      const assignmentId = assignmentData.id
      const studentAssignments = selectedChildren.map((childId: string) => ({
        assignment_id: assignmentId,
        student_id: childId,
        completed: false,
      }))

      try {
        await db.insert(student_assignments).values(studentAssignments)
      } catch {
        return NextResponse.json(
          { error: 'Assignment created but failed to assign to some students' },
          { status: 207 }, // Partial success
        )
      }
    }

    return NextResponse.json({
      success: true,
      assignment: assignmentData,
      message: `Assignment "${title.trim()}" created successfully`,
    })
  } catch {
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}

export async function PUT(request: NextRequest) {
  try {
    const url = new URL(request.url)
    const assignmentId = url.searchParams.get('id')

    if (!assignmentId) {
      return NextResponse.json(
        { error: 'Assignment ID is required' },
        { status: 400 },
      )
    }

    const {
      title,
      content,
      links,
      due_date,
      category,
      selectedChildren,
      is_recurring,
      recurrence_pattern,
      recurrence_end_date,
    } = await request.json()

    if (!title?.trim()) {
      return NextResponse.json(
        { error: 'Assignment title is required' },
        { status: 400 },
      )
    }

    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)
    
    if (authError || !user) {
      return NextResponse.json(
        { error: 'You must be logged in to update assignments' },
        { status: 401 },
      )
    }

    // First, check if the assignment exists
    const [existingAssignment] = await db
      .select({
        id: assignments.id,
        title: assignments.title,
        parent_id: assignments.parent_id,
      })
      .from(assignments)
      .where(eq(assignments.id, assignmentId))
      .limit(1)

    if (!existingAssignment) {
      return NextResponse.json(
        { error: 'Assignment not found' },
        { status: 404 },
      )
    }

    // Check permissions
    if (user.role !== 'admin' && existingAssignment.parent_id !== user.id) {
      return NextResponse.json(
        { error: 'You do not have permission to update this assignment' },
        { status: 403 },
      )
    }

    // Parents may assign only to their own children
    if (
      user.role !== 'admin' &&
      Array.isArray(selectedChildren) &&
      !(await allChildrenOf(user.id, selectedChildren))
    ) {
      return NextResponse.json(
        { error: 'You can only assign to your own children' },
        { status: 403 },
      )
    }

    // Update the assignment - ensure dates are properly formatted
    const parsedDueDate = due_date
      ? new Date(due_date).toISOString().split('T')[0]
      : null
    const parsedRecurrenceEndDate =
      is_recurring && recurrence_end_date
        ? new Date(recurrence_end_date).toISOString().split('T')[0]
        : null

    const updateData = {
      title: title.trim(),
      content: content,
      links: links || [],
      // A missing due date fails the NOT NULL check, as it did before
      due_date: parsedDueDate as string,
      category: category || '',
      is_recurring: is_recurring || false,
      recurrence_pattern: is_recurring ? recurrence_pattern : null,
      recurrence_end_date: parsedRecurrenceEndDate,
      next_due_date: is_recurring ? parsedDueDate : null,
    }

    let assignmentData: (typeof assignments.$inferSelect)[]
    try {
      assignmentData = await db
        .update(assignments)
        .set(updateData)
        .where(
          and(
            eq(assignments.id, assignmentId),
            // Only filter by parent_id for non-admin users
            user.role !== 'admin'
              ? eq(assignments.parent_id, user.id)
              : undefined,
          ),
        )
        .returning()
    } catch (assignmentError: unknown) {
      return NextResponse.json(
        {
          error: publicError('Failed to update assignment', assignmentError),
        },
        { status: 500 },
      )
    }

    if (assignmentData.length === 0) {
      return NextResponse.json(
        {
          error:
            'Assignment not found or you do not have permission to update it',
        },
        { status: 404 },
      )
    }

    // Get the first (and should be only) updated assignment
    const updatedAssignment = assignmentData[0]

    // Update student assignments if selectedChildren is provided
    if (selectedChildren && Array.isArray(selectedChildren)) {
      // Students that stay keep their completion.
      try {
        await syncStudentAssignments(assignmentId, selectedChildren)
      } catch {
        return NextResponse.json(
          {
            error:
              'Assignment updated but failed to update student assignments',
          },
          { status: 207 }, // Partial success
        )
      }
    }

    return NextResponse.json({
      success: true,
      assignment: updatedAssignment,
      message: `Assignment "${title.trim()}" updated successfully`,
    })
  } catch {
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const url = new URL(request.url)
    const assignmentId = url.searchParams.get('id')

    if (!assignmentId) {
      return NextResponse.json(
        { error: 'Assignment ID is required' },
        { status: 400 },
      )
    }

    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)
    
    if (authError || !user) {
      return NextResponse.json(
        { error: 'You must be logged in to delete assignments' },
        { status: 401 },
      )
    }

    // Delete the assignment (this will cascade to student_assignments due to foreign key)
    try {
      await db.delete(assignments).where(
        and(
          eq(assignments.id, assignmentId),
          // Only filter by parent_id for non-admin users
          user.role !== 'admin' ? eq(assignments.parent_id, user.id) : undefined,
        ),
      )
    } catch (deleteError: unknown) {
      return NextResponse.json(
        {
          error: publicError('Failed to delete assignment', deleteError),
        },
        { status: 500 },
      )
    }

    return NextResponse.json({
      success: true,
      message: 'Assignment deleted successfully',
    })
  } catch {
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}
