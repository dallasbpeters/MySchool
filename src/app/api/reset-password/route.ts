import { NextRequest, NextResponse } from 'next/server'
import { APIError } from 'better-auth/api'
import { auth } from '@/lib/auth/auth'

export async function POST(request: NextRequest) {
  try {
    const { password, token } = await request.json()

    if (!password || password.length < 6) {
      return NextResponse.json(
        { error: 'Password must be at least 6 characters long' },
        { status: 400 },
      )
    }

    if (!token) {
      return NextResponse.json(
        { error: 'Invalid session. Please try the reset link again.' },
        { status: 401 },
      )
    }

    try {
      await auth.api.resetPassword({
        body: { newPassword: password, token },
      })
    } catch (error) {
      if (error instanceof APIError) {
        return NextResponse.json(
          { error: error.message || 'Failed to update password' },
          { status: 400 },
        )
      }
      throw error
    }

    return NextResponse.json({ success: true })
  } catch (error: unknown) {
    console.error('API error:', error)

    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}
