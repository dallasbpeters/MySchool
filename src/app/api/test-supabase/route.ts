import { NextResponse } from 'next/server'
import { sql } from 'drizzle-orm'
import { getAuthUserWithProfile } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { profiles } from '@/lib/db/schema'

// Database connectivity check. The path is kept from the Supabase days.
export async function GET() {
  try {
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

    await db.execute(sql`select 1`)
    const profilesCount = await db.$count(profiles)

    return NextResponse.json({
      status: 'success',
      databaseReachable: true,
      profilesCount,
      timestamp: new Date().toISOString(),
    })
  } catch (error: unknown) {
    console.error('API error:', error)

    return NextResponse.json(
      {
        error: (error as Error).message || 'Unknown error occurred',
        timestamp: new Date().toISOString(),
      },
      { status: 500 },
    )
  }
}
