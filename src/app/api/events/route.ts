import { NextRequest, NextResponse } from 'next/server'
import { and, asc, eq, inArray, or } from 'drizzle-orm'
import { canAccessStudent, getAuthUser, getProfile } from '@/lib/auth/server'
import { db } from '@/lib/db'
import {
  assignments,
  events,
  profiles,
  student_assignments,
} from '@/lib/db/schema'
import { generateStudentInitials } from '@/utils/student-initials'
import { assignmentToCalendarItem, calculateAssignmentStatus } from '@/utils/assignment-display'
import { CalendarItem, StudentInfo, RolePermissions } from '@/types/calendar-integration'
import { Assignment } from '@/types'
import { publicError } from '@/lib/api-error'

// Row-level security is gone. Only the creator, the event's user, that
// user's parent, or an admin may update or delete an event.
async function canModifyEvent(
  actor: { id: string; role: string | null },
  event: { user_id: string | null; created_by: string | null },
): Promise<boolean> {
  if (actor.role === 'admin') return true
  if (event.created_by === actor.id) return true
  if (event.user_id === actor.id) return true
  if (actor.role === 'parent' && event.user_id) {
    const eventUser = await getProfile(event.user_id)
    return eventUser?.parent_id === actor.id
  }
  return false
}

export async function GET() {
  try {
    // Get the current user
    const user = await getAuthUser()

    if (!user) {
      return NextResponse.json({
        events: [],
        users: [],
        error: 'No user found',
      })
    }

    // Get user profile
    const profile = await getProfile(user.id)

    if (!profile) {
      return NextResponse.json({
        events: [],
        users: [],
        error: 'Profile not found',
      })
    }

    // Children of a parent. Used for event and assignment visibility.
    let childIds: string[] = []
    if (profile.role === 'parent') {
      const childRows = await db
        .select({ id: profiles.id })
        .from(profiles)
        .where(eq(profiles.parent_id, user.id))
      childIds = childRows.map((child) => child.id)
    }

    // Events the user may see (this replaces the old row-level security):
    // admin: all. Everyone else: their own events and events they created.
    // Parent: also their children's events. Student: also their parent's events.
    let eventsVisibility
    if (profile.role !== 'admin') {
      const visibleUserIds = [user.id, ...childIds]
      if (profile.role === 'student' && profile.parent_id) {
        visibleUserIds.push(profile.parent_id)
      }
      eventsVisibility = or(
        inArray(events.user_id, visibleUserIds),
        eq(events.created_by, user.id),
      )
    }

    let eventsData = []
    let eventsError: Error | null = null
    try {
      eventsData = await db
        .select({
          id: events.id,
          title: events.title,
          description: events.description,
          start_date: events.start_date,
          end_date: events.end_date,
          color: events.color,
          user_id: events.user_id,
          created_by: events.created_by,
          created_at: events.created_at,
          profiles: { id: profiles.id, name: profiles.name },
        })
        .from(events)
        .leftJoin(profiles, eq(events.user_id, profiles.id))
        .where(eventsVisibility)
        .orderBy(asc(events.start_date))
    } catch (error) {
      eventsError = error instanceof Error ? error : new Error(String(error))
    }

    // Get assignments to display as calendar events
    let assignmentsData = []

    if (profile.role === 'admin') {
      // Admin: get all assignments with student details
      // (replaces the get_all_assignments_with_parents RPC)
      const allAssignments = await db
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

      // Get student assignments with names for all assignments
      if (allAssignments.length > 0) {
        const assignmentIds = allAssignments.map((a) => a.id)
        const studentAssignments = await db
          .select({
            assignment_id: student_assignments.assignment_id,
            student_id: student_assignments.student_id,
            name: profiles.name,
          })
          .from(student_assignments)
          .innerJoin(profiles, eq(student_assignments.student_id, profiles.id))
          .where(
            and(
              inArray(student_assignments.assignment_id, assignmentIds),
              eq(profiles.role, 'student'),
            ),
          )

        // Map student names to assignments
        const studentMap = new Map()
        studentAssignments.forEach((sa) => {
          if (!studentMap.has(sa.assignment_id)) {
            studentMap.set(sa.assignment_id, [])
          }
          studentMap.get(sa.assignment_id).push(sa.name)
        })

        // Add student names to assignments
        assignmentsData = allAssignments.map((assignment) => ({
          ...assignment,
          assigned_students: studentMap.get(assignment.id) || [],
        }))
      } else {
        assignmentsData = []
      }
    } else if (profile.role === 'parent') {
      // Parent: get their children's assignments with student details
      const childrenAssignments = await db
        .select({
          assignment: assignments,
          student_name: profiles.name,
        })
        .from(assignments)
        .innerJoin(
          student_assignments,
          eq(student_assignments.assignment_id, assignments.id),
        )
        .innerJoin(profiles, eq(student_assignments.student_id, profiles.id))
        .where(eq(profiles.parent_id, user.id))

      // Also get assignments created by the parent (their own assignments)
      const parentAssignments = await db
        .select()
        .from(assignments)
        .where(eq(assignments.parent_id, user.id))

      // Group assignments with student relationships
      const assignmentMap = new Map()
      childrenAssignments.forEach(({ assignment, student_name }) => {
        const assignmentId = assignment.id
        if (!assignmentMap.has(assignmentId)) {
          assignmentMap.set(assignmentId, {
            ...assignment,
            assigned_students: [],
          })
        }
        if (
          student_name &&
          !assignmentMap.get(assignmentId).assigned_students.includes(student_name)
        ) {
          assignmentMap.get(assignmentId).assigned_students.push(student_name)
        }
      })

      // Add parent's own assignments (assignments they created)
      parentAssignments.forEach((assignment) => {
        if (!assignmentMap.has(assignment.id)) {
          assignmentMap.set(assignment.id, {
            ...assignment,
            assigned_students: ['Me'], // Parent sees their own created assignments
          })
        }
      })

      assignmentsData = Array.from(assignmentMap.values())
    } else {
      // Student: get their assigned assignments with their own name
      // First try to get assignments through student_assignments table
      const studentAssignmentRows = await db
        .select({ assignment: assignments })
        .from(assignments)
        .innerJoin(
          student_assignments,
          eq(student_assignments.assignment_id, assignments.id),
        )
        .where(eq(student_assignments.student_id, user.id))
      const studentAssignments = studentAssignmentRows.map(
        (row) => row.assignment,
      )

      // Also get assignments where the student is the parent_id (for student-created assignments)
      const ownAssignments = await db
        .select()
        .from(assignments)
        .where(eq(assignments.parent_id, user.id))

      // Combine both sets of assignments
      const allStudentAssignments = [...studentAssignments, ...ownAssignments]

      // Remove duplicates by ID
      const uniqueAssignments = allStudentAssignments.filter(
        (assignment, index, self) => 
          index === self.findIndex(a => a.id === assignment.id)
      )

      assignmentsData = uniqueAssignments.map((assignment) => ({
        ...assignment,
        assigned_students: [profile.name || 'Me'],
      }))
    }

    if (eventsError) {
      return NextResponse.json({
        events: [],
        users: [],
        error: publicError('Failed to load events', eventsError),
      })
    }

    // Format regular events for Big Calendar component
    const formattedEvents =
      eventsData?.map(
        (event: {
          id: string
          title: string
          description?: string | null
          start_date: Date
          end_date: Date
          color: string | null
          user_id: string | null
          profiles?: { name: string | null } | null
        }) => ({
          id: event.id, // Keep as string UUID
          type: 'event',
          title: event.title,
          description: event.description || '',
          startDate: event.start_date,
          endDate: event.end_date,
          color: event.color,
          user: {
            id: event.user_id,
            name: event.profiles?.name || 'Unknown User',
            picturePath: null, // Optional for calendar interface
          },
        }),
      ) || []

    // Get completion data for assignments to determine colors
    const assignmentCompletionMap = new Map()
    if (assignmentsData && assignmentsData.length > 0) {
      const assignmentIds = assignmentsData.map((a) => a.id)
      // A student sees only their own rows, a parent only their
      // children's rows (row-level security used to do this).
      const completionScope =
        profile.role === 'admin'
          ? undefined
          : profile.role === 'parent'
            ? inArray(student_assignments.student_id, [user.id, ...childIds])
            : eq(student_assignments.student_id, user.id)
      const completionData = await db
        .select({
          assignment_id: student_assignments.assignment_id,
          completed: student_assignments.completed,
          student_id: student_assignments.student_id,
        })
        .from(student_assignments)
        .where(
          and(
            inArray(student_assignments.assignment_id, assignmentIds),
            completionScope,
          ),
        )

      // Create a map of assignment completion status
      completionData?.forEach(
        (completion: {
          assignment_id: string
          student_id: string
          completed: boolean | null
        }) => {
          const key = completion.assignment_id
          if (!assignmentCompletionMap.has(key)) {
            assignmentCompletionMap.set(key, { completed: [], incomplete: [] })
          }
          if (completion.completed) {
            assignmentCompletionMap
              .get(key)
              .completed.push(completion.student_id)
          } else {
            assignmentCompletionMap
              .get(key)
              .incomplete.push(completion.student_id)
          }
        },
      )
    }

    // Get student profile data for initial generation
    const allStudentIds = new Set<string>()
    assignmentsData?.forEach(assignment => {
      const completionData = assignmentCompletionMap.get(assignment.id)
      if (completionData) {
        completionData.completed.forEach((id: string) => allStudentIds.add(id))
        completionData.incomplete.forEach((id: string) => allStudentIds.add(id))
      } else {
        // If no student assignments found, add the assignment creator for fallback
        if (assignment.parent_id) {
          allStudentIds.add(assignment.parent_id)
        }
      }
    })

    // Fetch student profile data for initial generation
    // Get all student profiles since many assignments don't have student_assignments records
    const studentProfiles = await db
      .select({ id: profiles.id, name: profiles.name })
      .from(profiles)
      .where(eq(profiles.role, 'student'))

    // Create student info map for initial generation
    const studentInfoMap = new Map<string, StudentInfo>()
    studentProfiles?.forEach(student => {
      // Split the name into first and last name
      const nameParts = (student.name || '').split(' ')
      const firstName = nameParts[0] || 'Student'
      let lastName = nameParts.slice(1).join(' ')

      // For single names, keep lastName empty so initials generator can handle it
      if (!lastName) {
        lastName = '' // Empty lastName - initials generator will use single letter
      }

      studentInfoMap.set(student.id, {
        id: student.id,
        firstName,
        lastName
      })
    })


    // Get parent/creator information for assignments
    const parentIds = [...new Set(assignmentsData.map(a => a.parent_id).filter(Boolean))]
    const parentProfiles =
      parentIds.length > 0
        ? await db
            .select({ id: profiles.id, name: profiles.name })
            .from(profiles)
            .where(inArray(profiles.id, parentIds))
        : []

    const parentInfoMap = new Map<string, { id: string; name: string }>()
    parentProfiles?.forEach(parent => {
      parentInfoMap.set(parent.id, parent)
    })

    // Format assignments as calendar events with student initials
    const assignmentEvents: CalendarItem[] =
      assignmentsData?.map(
        (
          assignment: Assignment & {
            assigned_students?: string[]
            profiles?: { name: string }
            parent_name?: string
          },
        ) => {
          const completionData = assignmentCompletionMap.get(assignment.id)
          
          // Calculate completion status
          const completions = []
          if (completionData) {
            completionData.completed.forEach((studentId: string) => {
              completions.push({ student_id: studentId, completed: true })
            })
            completionData.incomplete.forEach((studentId: string) => {
              completions.push({ student_id: studentId, completed: false })
            })
          }

          // If no student assignments found, don't assign to anyone
          // Assignments should only show students who are actually assigned

          const completionStatus = calculateAssignmentStatus(completions)

          // Get student info for this assignment
          const assignmentStudentInfo: StudentInfo[] = []
          completions.forEach(completion => {
            const studentInfo = studentInfoMap.get(completion.student_id)
            if (studentInfo) {
              assignmentStudentInfo.push(studentInfo)
            }
          })

          // Generate student initials
          const studentInitials = generateStudentInitials(assignmentStudentInfo)

          // Get responsible party (all assigned students) information
          let responsibleParty = { id: '', name: 'No Students Assigned' }
          if (assignmentStudentInfo.length > 0) {
            const studentNames = assignmentStudentInfo.map(student => 
              `${student.firstName} ${student.lastName}`
            ).join(', ')
            
            responsibleParty = {
              id: assignmentStudentInfo[0].id, // Use first student's ID for primary reference
              name: studentNames
            }
          }

          // Convert assignment to calendar item format with responsible party
          const formattedAssignment: Assignment = {
            ...assignment,
            content: assignment.content || '',
            links: assignment.links || []
          }
          return assignmentToCalendarItem(
            formattedAssignment,
            studentInitials,
            completionStatus,
            responsibleParty
          )
        },
      ) || []

    // Combine events and assignments
    const _allEvents = [...formattedEvents, ...assignmentEvents]

    // Get users based on role
    let usersData = []
    if (profile.role === 'admin') {
      // Admin: get all students AND themselves
      const allStudents = await db
        .select({ id: profiles.id, name: profiles.name })
        .from(profiles)
        .where(eq(profiles.role, 'student'))
        .orderBy(asc(profiles.name))

      // Add admin user to the list
      const studentsWithAdmin = [
        { id: user.id, name: 'Me (Admin)', picturePath: null },
        ...(allStudents?.map((student) => ({
          ...student,
          picturePath: null,
        })) || []),
      ]
      usersData = studentsWithAdmin
    } else if (profile.role === 'parent') {
      // Parent: get their children AND themselves
      const children = await db
        .select({ id: profiles.id, name: profiles.name })
        .from(profiles)
        .where(and(eq(profiles.parent_id, user.id), eq(profiles.role, 'student')))
        .orderBy(asc(profiles.name))

      // Add parent to the list
      const childrenWithParent = [
        { id: user.id, name: profile.name || 'Me', picturePath: null },
        ...(children?.map((child) => ({ ...child, picturePath: null })) || []),
      ]
      usersData = childrenWithParent
    } else {
      // Student: just themselves
      usersData = [
        {
          id: user.id,
          name: profile.name || 'Me',
          picturePath: null,
        },
      ]
    }

    // Determine user permissions based on role
    const permissions: RolePermissions = {
      userId: user.id,
      role: profile.role as 'student' | 'parent' | 'admin',
      canViewKanban: profile.role === 'parent' || profile.role === 'admin',
      canCreateAssignments: profile.role === 'parent' || profile.role === 'admin',
      canEditAssignments: profile.role === 'parent' || profile.role === 'admin',
      canEditOwnEvents: true,
      canEditAllEvents: profile.role === 'admin',
      studentIds: profile.role === 'parent' ? 
        (usersData.filter(u => u.id !== user.id).map(u => u.id)) : 
        (profile.role === 'student' ? [user.id] : []),
      visibleAssignments: assignmentEvents.map(ae => ae.id),
      visibleEvents: formattedEvents.map(fe => fe.id)
    }

    return NextResponse.json({
      events: formattedEvents,
      assignments: assignmentEvents,
      users: usersData,
      permissions: permissions
    })
  } catch (error: unknown) {
    console.error('Error in GET /api/events:', error)
    return NextResponse.json({
      events: [],
      users: [],
      error: 'Internal server error',
    })
  }
}

export async function POST(request: NextRequest) {
  try {
    const { title, description, startDate, endDate, color, userId } =
      await request.json()

    if (!title?.trim()) {
      return NextResponse.json(
        { error: 'Event title is required' },
        { status: 400 },
      )
    }

    if (!startDate || !endDate) {
      return NextResponse.json(
        { error: 'Start date and end date are required' },
        { status: 400 },
      )
    }

    // Get the current user
    const user = await getAuthUser()

    if (!user) {
      return NextResponse.json(
        { error: 'You must be logged in to create events' },
        { status: 401 },
      )
    }

    // An event for someone else: only that user's parent or an admin.
    if (userId && userId !== user.id) {
      const profile = await getProfile(user.id)
      const allowed =
        !!profile &&
        (await canAccessStudent({ id: user.id, role: profile.role }, userId))
      if (!allowed) {
        return NextResponse.json(
          { error: 'You do not have permission to create events for this user' },
          { status: 403 },
        )
      }
    }

    // Create the event
    let eventData
    try {
      const [created] = await db
        .insert(events)
        .values({
          title: title.trim(),
          description: description || '',
          start_date: new Date(startDate),
          end_date: new Date(endDate),
          color: color || 'blue',
          user_id: userId || user.id,
          created_by: user.id,
        })
        .returning()
      eventData = created
    } catch (eventError) {
      return NextResponse.json(
        {
          error: publicError('Failed to create event', eventError),
        },
        { status: 500 },
      )
    }

    return NextResponse.json({
      success: true,
      event: eventData,
      message: `Event "${title.trim()}" created successfully`,
    })
  } catch (error: unknown) {
    console.error('Error in POST /api/events:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}

export async function PUT(request: NextRequest) {
  try {
    const url = new URL(request.url)
    const eventId = url.searchParams.get('id')

    if (!eventId) {
      return NextResponse.json(
        { error: 'Event ID is required' },
        { status: 400 },
      )
    }

    const { title, description, startDate, endDate, color, userId } =
      await request.json()

    if (!title?.trim()) {
      return NextResponse.json(
        { error: 'Event title is required' },
        { status: 400 },
      )
    }

    // Get the current user
    const user = await getAuthUser()

    if (!user) {
      return NextResponse.json(
        { error: 'You must be logged in to update events' },
        { status: 401 },
      )
    }

    // Update the event
    let eventData
    try {
      const profile = await getProfile(user.id)
      const actor = { id: user.id, role: profile?.role ?? null }

      const [existing] = await db
        .select({ user_id: events.user_id, created_by: events.created_by })
        .from(events)
        .where(eq(events.id, eventId))
        .limit(1)

      // No row and no permission give the same answer, as before.
      if (!existing || !profile || !(await canModifyEvent(actor, existing))) {
        return NextResponse.json(
          { error: 'Event not found or no permission to update' },
          { status: 404 },
        )
      }

      // Moving the event to another user: only to yourself, your child,
      // or (admin) anyone.
      if (
        userId &&
        userId !== existing.user_id &&
        !(await canAccessStudent(actor, userId))
      ) {
        return NextResponse.json(
          { error: 'Event not found or no permission to update' },
          { status: 404 },
        )
      }

      eventData = await db
        .update(events)
        .set({
          title: title.trim(),
          description: description || '',
          start_date: startDate ? new Date(startDate) : undefined,
          end_date: endDate ? new Date(endDate) : undefined,
          color: color || 'blue',
          user_id: userId,
          updated_at: new Date(),
        })
        .where(eq(events.id, eventId))
        .returning()
    } catch (eventError) {
      return NextResponse.json(
        {
          error: publicError('Failed to update event', eventError),
        },
        { status: 500 },
      )
    }

    if (!eventData || eventData.length === 0) {
      return NextResponse.json(
        { error: 'Event not found or no permission to update' },
        { status: 404 },
      )
    }

    return NextResponse.json({
      success: true,
      event: eventData[0],
      message: `Event "${title.trim()}" updated successfully`,
    })
  } catch (error: unknown) {
    console.error('Error in POST /api/events:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const url = new URL(request.url)
    const eventId = url.searchParams.get('id')

    if (!eventId) {
      return NextResponse.json(
        { error: 'Event ID is required' },
        { status: 400 },
      )
    }

    // Get the current user
    const user = await getAuthUser()

    if (!user) {
      return NextResponse.json(
        { error: 'You must be logged in to delete events' },
        { status: 401 },
      )
    }

    // Delete the event
    try {
      const [existing] = await db
        .select({ user_id: events.user_id, created_by: events.created_by })
        .from(events)
        .where(eq(events.id, eventId))
        .limit(1)

      // A missing event still answers success, as before.
      if (existing) {
        const profile = await getProfile(user.id)
        const allowed =
          !!profile &&
          (await canModifyEvent({ id: user.id, role: profile.role }, existing))
        if (!allowed) {
          return NextResponse.json(
            { error: 'You do not have permission to delete this event' },
            { status: 403 },
          )
        }

        await db.delete(events).where(eq(events.id, eventId))
      }
    } catch (deleteError) {
      return NextResponse.json(
        {
          error: publicError('Failed to delete event', deleteError),
        },
        { status: 500 },
      )
    }

    return NextResponse.json({
      success: true,
      message: 'Event deleted successfully',
    })
  } catch (error: unknown) {
    console.error('Error in POST /api/events:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}
