import { NextRequest, NextResponse } from 'next/server'
import { asc, eq } from 'drizzle-orm'
import { validateAuth } from '@/lib/auth/session-middleware'
import { db } from '@/lib/db'
import { profiles } from '@/lib/db/schema'
import { publicError } from '@/lib/api-error'

export async function GET(request: NextRequest) {
  try {
    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)
    
    if (authError || !user) {
      return NextResponse.json({ students: [], error: 'Authentication failed' })
    }

    // Verify admin role
    if (user.role !== 'admin') {
      return NextResponse.json(
        {
          students: [],
          error: 'Admin access required',
        },
        { status: 403 },
      )
    }

    // Get ALL students across all families with parent information
    // First get all students
    let studentsData
    try {
      studentsData = await db
        .select({
          id: profiles.id,
          name: profiles.name,
          email: profiles.email,
          created_at: profiles.created_at,
          parent_id: profiles.parent_id,
        })
        .from(profiles)
        .where(eq(profiles.role, 'student'))
        .orderBy(asc(profiles.name))
    } catch (studentsError) {
      return NextResponse.json({
        students: [],
        error: publicError('Request failed', studentsError),
      })
    }

    // Then get all parent names separately
    const parentsData = await db
      .select({ id: profiles.id, name: profiles.name })
      .from(profiles)
      .where(eq(profiles.role, 'parent'))

    // Create parent name lookup map
    const parentNameMap = new Map<string, string | null>()
    parentsData.forEach((parent) => {
      parentNameMap.set(parent.id, parent.name)
    })

    // Format students with parent information
    const studentsWithParents = studentsData.map((student) => ({
      id: student.id,
      name: student.name,
      email: student.email,
      created_at: student.created_at,
      parent_name:
        (student.parent_id && parentNameMap.get(student.parent_id)) ||
        'Unknown Parent',
    }))

    return NextResponse.json({
      students: studentsWithParents,
    })
  } catch (error: unknown) {
    console.error('Error in GET /api/admin/students:', error)
    return NextResponse.json({ students: [], error: 'Internal server error' })
  }
}
