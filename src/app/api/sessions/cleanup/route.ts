import { NextRequest, NextResponse } from 'next/server'
import { lt } from 'drizzle-orm'
import { db } from '@/lib/db'
import { session, verification } from '@/lib/db/schema'

export async function POST(request: NextRequest) {
  // Only a scheduler that knows CRON_SECRET may call this.
  // Without the first check, an unset secret would accept 'Bearer undefined'.
  const cronSecret = process.env.CRON_SECRET
  if (
    !cronSecret ||
    request.headers.get('authorization') !== `Bearer ${cronSecret}`
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const now = new Date()

    // Delete expired login sessions and expired reset tokens.
    await db.batch([
      db.delete(session).where(lt(session.expiresAt, now)),
      db.delete(verification).where(lt(verification.expiresAt, now)),
    ])

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Session cleanup error:', error)
    return NextResponse.json(
      { error: 'Failed to cleanup sessions' },
      { status: 500 },
    )
  }
}
