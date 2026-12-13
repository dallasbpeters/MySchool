import { NextRequest, NextResponse } from 'next/server'
import { and, asc, eq } from 'drizzle-orm'
import { validateAuth } from '@/lib/auth/session-middleware'
import { db } from '@/lib/db'
import { profiles } from '@/lib/db/schema'
import { publicError } from '@/lib/api-error'

export async function GET(request: NextRequest) {
  try {
    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)

    if (authError || !user) {
      return NextResponse.json({ children: [], error: 'Authentication failed' })
    }

    // Only parents and admins can access children data
    if (user.role !== 'parent' && user.role !== 'admin') {
      return NextResponse.json({
        children: [],
        error: 'Only parents and admins can access children data',
      })
    }

    // Get children profiles
    // For parents, only show their children. For admins, show all children.
    const filter =
      user.role === 'parent'
        ? and(eq(profiles.role, 'student'), eq(profiles.parent_id, user.id))
        : eq(profiles.role, 'student')

    let children
    try {
      children = await db
        .select({
          id: profiles.id,
          name: profiles.name,
          email: profiles.email,
          created_at: profiles.created_at,
          role: profiles.role,
          parent_id: profiles.parent_id,
        })
        .from(profiles)
        .where(filter)
        .orderBy(asc(profiles.created_at))
    } catch (childrenError) {
      return NextResponse.json({
        children: [],
        error: publicError('Failed to load children', childrenError),
      })
    }

    return NextResponse.json({
      children: children || [],
    })
  } catch (error: unknown) {
    console.error('Error in GET /api/children:', error)
    return NextResponse.json({ children: [], error: 'Internal server error' })
  }
}
