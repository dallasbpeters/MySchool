import { NextRequest, NextResponse } from 'next/server'
import { APIError } from 'better-auth/api'
import { auth } from '@/lib/auth/auth'

export async function POST(request: NextRequest) {
  try {
    const { email, password } = await request.json()

    if (!email || !password) {
      return NextResponse.json(
        { error: 'Email and password are required' },
        { status: 400 },
      )
    }

    try {
      // The nextCookies plugin sets the session cookie on the response.
      const result = await auth.api.signInEmail({
        body: { email, password },
        headers: request.headers,
      })

      return NextResponse.json({
        success: true,
        user: result.user,
      })
    } catch (error) {
      if (error instanceof APIError) {
        return NextResponse.json(
          { error: error.message || 'Invalid login credentials' },
          { status: 400 },
        )
      }
      throw error
    }
  } catch (error: unknown) {
    console.error('Error in POST /api/login:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}
