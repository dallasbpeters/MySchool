import { NextRequest, NextResponse } from 'next/server'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { validateAuth } from '@/lib/auth/session-middleware'
import { db } from '@/lib/db'
import { profiles } from '@/lib/db/schema'
import { publicError } from '@/lib/api-error'

export async function GET(request: NextRequest) {
  try {
    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)
    
    if (authError || !user) {
      return NextResponse.json({ families: [], error: 'Authentication failed' })
    }

    // Verify admin role
    if (user.role !== 'admin') {
      return NextResponse.json(
        {
          families: [],
          error: 'Admin access required',
        },
        { status: 403 },
      )
    }

    // Get all parents (including admins who have children)
    let parents
    try {
      parents = await db
        .select({
          id: profiles.id,
          name: profiles.name,
          email: profiles.email,
          role: profiles.role,
        })
        .from(profiles)
        .where(inArray(profiles.role, ['parent', 'admin']))
        .orderBy(asc(profiles.name))
    } catch (parentsError) {
      return NextResponse.json({
        families: [],
        error: publicError('Request failed', parentsError),
      })
    }

    // Get all children for each parent
    const families = []

    for (const parent of parents) {
      const children = await db
        .select({
          id: profiles.id,
          name: profiles.name,
          email: profiles.email,
        })
        .from(profiles)
        .where(and(eq(profiles.parent_id, parent.id), eq(profiles.role, 'student')))
        .orderBy(asc(profiles.name))

      // Only include families that have children
      if (children.length > 0) {
        families.push({
          parent_id: parent.id,
          parent_name: parent.name,
          parent_email: parent.email,
          children: children,
        })
      }
    }

    return NextResponse.json({
      families,
    })
  } catch (error: unknown) {
    console.error('Error in GET /api/admin/families:', error)
    return NextResponse.json({ families: [], error: 'Internal server error' })
  }
}
