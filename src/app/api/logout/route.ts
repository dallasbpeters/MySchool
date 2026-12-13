import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth/auth'

// Ends the session on the server. The nextCookies plugin clears the cookie.
// A stale or missing session is fine: the user ends up signed out either way.
export async function POST(request: NextRequest) {
  try {
    await auth.api.signOut({ headers: request.headers })
  } catch (error) {
    console.error('Sign-out failed:', error)
    return NextResponse.json({ error: 'Sign-out failed' }, { status: 500 })
  }
  return NextResponse.json({ success: true })
}
