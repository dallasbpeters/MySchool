import { NextRequest, NextResponse } from 'next/server'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { db } from '@/lib/db'
import { assignments, profiles, student_assignments } from '@/lib/db/schema'
import { validateAuth } from '@/lib/auth/session-middleware'
import { syncStudentAssignments } from '@/lib/db/assignments'
import { publicError } from '@/lib/api-error'

const toDateOnly = (value: unknown): string | null =>
  value ? new Date(value as string).toISOString().split('T')[0] : null

export async function GET(request: NextRequest) {
  try {
    const { user, error: authError } = await validateAuth(request)

    if (authError || !user) {
      return NextResponse.json({
        assignments: [],
        error: 'Authentication failed',
      })
    }

    // Verify admin role
    if (user.role !== 'admin') {
      return NextResponse.json(
        {
          assignments: [],
          error: 'Admin access required',
        },
        { status: 403 },
      )
    }

    // Get ALL assignments across all families, with the parent name
    const assignmentsData = await db
      .select({
        id: assignments.id,
        parent_id: assignments.parent_id,
        title: assignments.title,
        content: assignments.content,
        links: assignments.links,
        due_date: assignments.due_date,
        category: assignments.category,
        is_recurring: assignments.is_recurring,
        recurrence_pattern: assignments.recurrence_pattern,
        recurrence_end_date: assignments.recurrence_end_date,
        next_due_date: assignments.next_due_date,
        created_at: assignments.created_at,
        updated_at: assignments.updated_at,
        parent_name: profiles.name,
      })
      .from(assignments)
      .leftJoin(profiles, eq(assignments.parent_id, profiles.id))
      .orderBy(asc(assignments.due_date))

    // Get all student assignments to find assigned children
    const assignmentIds = assignmentsData.map((a) => a.id)

    const allStudentAssignments =
      assignmentIds.length > 0
        ? await db
            .select({
              assignment_id: student_assignments.assignment_id,
              student_id: student_assignments.student_id,
              name: profiles.name,
              parent_id: profiles.parent_id,
            })
            .from(student_assignments)
            .innerJoin(profiles, eq(student_assignments.student_id, profiles.id))
            .where(
              and(
                inArray(student_assignments.assignment_id, assignmentIds),
                eq(profiles.role, 'student'),
              ),
            )
        : []

    // Create maps for assigned children (names and full details).
    // A recurring assignment has many rows per student. List each student once.
    const assignedChildrenMap = new Map<string, (string | null)[]>()
    const assignedChildrenDetailsMap = new Map<
      string,
      { id: string; name: string | null; parent_id: string | null }[]
    >()

    allStudentAssignments.forEach((sa) => {
      const details = assignedChildrenDetailsMap.get(sa.assignment_id) ?? []
      if (details.some((d) => d.id === sa.student_id)) return

      details.push({
        id: sa.student_id,
        name: sa.name,
        parent_id: sa.parent_id,
      })
      assignedChildrenDetailsMap.set(sa.assignment_id, details)

      const names = assignedChildrenMap.get(sa.assignment_id) ?? []
      names.push(sa.name)
      assignedChildrenMap.set(sa.assignment_id, names)
    })

    const assignmentsWithDetails = assignmentsData.map((a) => ({
      ...a,
      links: Array.isArray(a.links) ? a.links : [],
      assigned_children: assignedChildrenMap.get(a.id) || [],
      assigned_children_details: assignedChildrenDetailsMap.get(a.id) || [],
      parent_name: a.parent_name || 'Unknown Parent',
    }))

    return NextResponse.json({
      assignments: assignmentsWithDetails,
    })
  } catch (error: unknown) {
    console.error('Error in GET /api/admin/assignments:', error)
    return NextResponse.json({
      assignments: [],
      error: 'Internal server error',
    })
  }
}

export async function POST(request: NextRequest) {
  try {
    const requestBody = await request.json()
    const {
      title,
      content,
      links,
      due_date,
      category,
      selectedChildren,
      selectedParent,
      is_recurring,
      recurrence_pattern,
      recurrence_end_date,
    } = requestBody

    if (!title?.trim()) {
      return NextResponse.json(
        { error: 'Assignment title is required' },
        { status: 400 },
      )
    }

    if (!Array.isArray(selectedChildren) || selectedChildren.length === 0) {
      return NextResponse.json(
        { error: 'Please select at least one student for this assignment' },
        { status: 400 },
      )
    }

    const { user, error: authError } = await validateAuth(request)

    if (authError || !user) {
      return NextResponse.json(
        { error: 'You must be logged in to create assignments' },
        { status: 401 },
      )
    }

    if (user.role !== 'admin') {
      return NextResponse.json(
        { error: 'Admin access required' },
        { status: 403 },
      )
    }

    const parsedDueDate = toDateOnly(due_date)
    const parsedRecurrenceEndDate =
      is_recurring && recurrence_end_date
        ? toDateOnly(recurrence_end_date)
        : null

    let createdAssignment
    try {
      const [row] = await db
        .insert(assignments)
        .values({
          parent_id: selectedParent || user.id, // Selected parent, or admin as fallback
          title: title.trim(),
          content: content,
          links: links || [],
          due_date: parsedDueDate as string,
          category: category || '',
          is_recurring: is_recurring || false,
          recurrence_pattern: is_recurring ? recurrence_pattern : null,
          recurrence_end_date: parsedRecurrenceEndDate,
          next_due_date: is_recurring ? parsedDueDate : null,
        })
        .returning()
      createdAssignment = row
    } catch (assignmentError) {
      return NextResponse.json(
        {
          error: publicError('Failed to create assignment', assignmentError),
        },
        { status: 500 },
      )
    }

    if (!createdAssignment) {
      return NextResponse.json(
        { error: 'Assignment creation failed' },
        { status: 500 },
      )
    }

    // Create student assignments for selected children
    try {
      await syncStudentAssignments(createdAssignment.id, selectedChildren)
    } catch (assignError) {
      console.error('Failed to assign students:', assignError)
      return NextResponse.json(
        { error: 'Assignment created but failed to assign to some students' },
        { status: 207 },
      )
    }

    return NextResponse.json({
      success: true,
      assignment: createdAssignment,
      message: `Assignment "${title.trim()}" created successfully`,
    })
  } catch (error: unknown) {
    console.error('Error in admin assignments route:', error)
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

    const requestBody = await request.json()
    const {
      title,
      content,
      links,
      due_date,
      category,
      selectedChildren,
      selectedParent,
      is_recurring,
      recurrence_pattern,
      recurrence_end_date,
    } = requestBody

    if (!title?.trim()) {
      return NextResponse.json(
        { error: 'Assignment title is required' },
        { status: 400 },
      )
    }

    const { user, error: authError } = await validateAuth(request)

    if (authError || !user) {
      return NextResponse.json(
        { error: 'You must be logged in to update assignments' },
        { status: 401 },
      )
    }

    if (user.role !== 'admin') {
      return NextResponse.json(
        { error: 'Admin access required' },
        { status: 403 },
      )
    }

    const parsedDueDate = toDateOnly(due_date)
    const parsedRecurrenceEndDate =
      is_recurring && recurrence_end_date
        ? toDateOnly(recurrence_end_date)
        : null

    let updatedAssignment
    try {
      const [row] = await db
        .update(assignments)
        .set({
          // Change the owner only when the admin picked a parent.
          ...(selectedParent ? { parent_id: selectedParent } : {}),
          title: title.trim(),
          content: content,
          links: links || [],
          ...(parsedDueDate ? { due_date: parsedDueDate } : {}),
          category: category || '',
          is_recurring: is_recurring || false,
          recurrence_pattern: is_recurring ? recurrence_pattern : null,
          recurrence_end_date: parsedRecurrenceEndDate,
          next_due_date: is_recurring ? parsedDueDate : null,
          updated_at: new Date(),
        })
        .where(eq(assignments.id, assignmentId))
        .returning()
      updatedAssignment = row
    } catch (assignmentError) {
      return NextResponse.json(
        {
          error: publicError('Failed to update assignment', assignmentError),
        },
        { status: 500 },
      )
    }

    if (!updatedAssignment) {
      return NextResponse.json(
        { error: 'Assignment not found or no permission to update' },
        { status: 404 },
      )
    }

    // Update student assignments
    if (selectedChildren && Array.isArray(selectedChildren)) {
      try {
        await syncStudentAssignments(assignmentId, selectedChildren)
      } catch (upsertError) {
        console.error('Failed to update student assignments:', upsertError)
        return NextResponse.json(
          {
            error:
              'Assignment updated but failed to update student assignments',
          },
          { status: 207 },
        )
      }
    }

    return NextResponse.json({
      success: true,
      assignment: updatedAssignment,
      message: `Assignment "${title.trim()}" updated successfully`,
    })
  } catch (error: unknown) {
    console.error('Error in admin assignments route:', error)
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

    const { user, error: authError } = await validateAuth(request)

    if (authError || !user) {
      return NextResponse.json(
        { error: 'You must be logged in to delete assignments' },
        { status: 401 },
      )
    }

    if (user.role !== 'admin') {
      return NextResponse.json(
        { error: 'Admin access required' },
        { status: 403 },
      )
    }

    // Rows in student_assignments and assignment_notes go too (ON DELETE CASCADE).
    try {
      await db.delete(assignments).where(eq(assignments.id, assignmentId))
    } catch (deleteError) {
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
  } catch (error: unknown) {
    console.error('Error in admin assignments route:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}
