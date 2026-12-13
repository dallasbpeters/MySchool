import { NextRequest, NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db'
import { signup_codes } from '@/lib/db/schema'

// PUBLIC: the signup form calls this before the user has an account.
// It answers for one exact code and returns nothing else about it.
export async function GET(request: NextRequest) {
  const invalid = { valid: false, used: false, child_name: null }

  try {
    const code = (request.nextUrl.searchParams.get('code') || '')
      .trim()
      .toUpperCase()

    if (!code) {
      return NextResponse.json(invalid)
    }

    const [row] = await db
      .select({
        child_name: signup_codes.child_name,
        used: signup_codes.used,
        expires_at: signup_codes.expires_at,
      })
      .from(signup_codes)
      .where(eq(signup_codes.code, code))
      .limit(1)

    if (!row) {
      return NextResponse.json(invalid)
    }

    if (row.used) {
      return NextResponse.json({ valid: false, used: true, child_name: null })
    }

    // An expired code is invalid
    if (row.expires_at && row.expires_at.getTime() <= Date.now()) {
      return NextResponse.json(invalid)
    }

    return NextResponse.json({
      valid: true,
      used: false,
      child_name: row.child_name,
    })
  } catch (error: unknown) {
    console.error('Error in GET /api/signup-codes/validate:', error)
    return NextResponse.json(invalid, { status: 500 })
  }
}
