import { NextResponse } from 'next/server'
import { desc } from 'drizzle-orm'
import { getAuthUserWithProfile } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { profiles as profilesTable } from '@/lib/db/schema'

export async function GET() {
  try {
    // This lists every profile. Admins only.
    const { user, profile } = await getAuthUserWithProfile()

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (profile?.role !== 'admin') {
      return NextResponse.json(
        { error: 'Admin access required' },
        { status: 403 },
      )
    }

    // Get all profiles to see what's in the database
    const profiles = await db
      .select()
      .from(profilesTable)
      .orderBy(desc(profilesTable.created_at))

    return NextResponse.json({ profiles })
  } catch (error: unknown) {
    console.error('Error in GET /api/check-profiles:', error)
    return NextResponse.json(
      { error: 'Failed to load profiles' },
      { status: 500 },
    )
  }
}
