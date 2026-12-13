import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { profiles } from '@/lib/db/schema'
import { getAuthUser, getProfile } from '@/lib/auth/server'
import { publicError } from '@/lib/api-error'

export async function POST() {
  const user = await getAuthUser()

  if (!user) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  }

  // Check if profile already exists
  const existingProfile = await getProfile(user.id)

  if (existingProfile) {
    return NextResponse.json({
      success: true,
      message: 'Profile already exists',
    })
  }

  // Create the profile
  try {
    const [profile] = await db
      .insert(profiles)
      .values({
        id: user.id,
        email: user.email,
        role: 'parent',
        name: user.name || 'Authenticated User',
      })
      .returning()

    return NextResponse.json({ success: true, profile })
  } catch (error) {
    return NextResponse.json(
      { error: publicError('Failed to create profile', error) },
      { status: 500 },
    )
  }
}
