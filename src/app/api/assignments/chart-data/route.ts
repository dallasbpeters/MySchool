import { NextResponse } from 'next/server'
import { and, eq, gte, inArray, lte } from 'drizzle-orm'
import { eachDayOfInterval, format, subDays } from 'date-fns'
import { getAuthUser, getProfile } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { profiles, student_assignments } from '@/lib/db/schema'

interface Child {
  id: string
  name: string
}

export async function GET() {
  try {
    // Get the current user
    const user = await getAuthUser()

    if (!user) {
      return NextResponse.json({ chartData: [], error: 'No user found' })
    }

    // Get user profile to check if they're a parent
    const profile = await getProfile(user.id)

    if (!profile || (profile.role !== 'parent' && profile.role !== 'admin')) {
      return NextResponse.json({ chartData: [], error: 'Access denied' })
    }

    // Get all children for this parent
    const childRows = await db
      .select({ id: profiles.id, name: profiles.name })
      .from(profiles)
      .where(and(eq(profiles.parent_id, user.id), eq(profiles.role, 'student')))
    const children: Child[] = childRows.map((c) => ({
      id: c.id,
      name: c.name as string,
    }))

    if (children.length === 0) {
      return NextResponse.json({
        chartData: [],
        children: [],
        error: 'No children found',
      })
    }

    // Get date range for the last 7 days
    const endDate = new Date()
    endDate.setHours(23, 59, 59, 999) // Ensure we include the full day
    const startDate = subDays(endDate, 6) // 7 days including today
    startDate.setHours(0, 0, 0, 0) // Start from beginning of day

    // Get all completed assignments for these children in the date range
    const completedAssignments = await db
      .select({
        completed_at: student_assignments.completed_at,
        student_id: student_assignments.student_id,
      })
      .from(student_assignments)
      .where(
        and(
          inArray(
            student_assignments.student_id,
            children.map((c: Child) => c.id),
          ),
          eq(student_assignments.completed, true),
          gte(student_assignments.completed_at, startDate),
          lte(student_assignments.completed_at, endDate),
        ),
      )

    // Generate chart data for each day
    const chartData = eachDayOfInterval({ start: startDate, end: endDate }).map(
      (date) => {
        const dayData: Record<string, string | number> = {
          date: format(date, 'yyyy-MM-dd'),
        }

        // Count completed assignments for each child on this day
        children.forEach((child: Child) => {
          const completedCount =
            completedAssignments.filter((assignment) => {
              const completedDate = assignment.completed_at as Date
              const dayStart = new Date(date)
              dayStart.setHours(0, 0, 0, 0)
              const dayEnd = new Date(date)
              dayEnd.setHours(23, 59, 59, 999)

              return (
                assignment.student_id === child.id &&
                completedDate >= dayStart &&
                completedDate <= dayEnd
              )
            }).length

          // Use child name as key for chart data
          dayData[child.name] = completedCount
        })

        return dayData
      },
    )

    // Create chart config
    const chartConfig: Record<string, { label: string; color?: string }> = {
      assignments: {
        label: 'Completed Assignments',
      },
    }

    // Add each child to config with a unique color
    const colors = [
      'var(--chart-1)',
      'var(--chart-2)',
      'var(--chart-3)',
      'var(--chart-4)',
      'var(--chart-5)',
    ]
    children.forEach((child: Child, index: number) => {
      chartConfig[child.name] = {
        label: child.name,
        color: colors[index % colors.length],
      }
    })

    return NextResponse.json({
      chartData,
      children: children.map((c: Child) => c.name),
      chartConfig,
    })
  } catch (error: unknown) {
    console.error('Error in GET /api/assignments/chart-data:', error)
    return NextResponse.json({
      chartData: [],
      children: [],
      chartConfig: {},
      error: 'Internal server error',
    })
  }
}
