import { NextRequest, NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { getAuthUser, getProfile } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { profiles } from '@/lib/db/schema'
import { publicError } from '@/lib/api-error'

export async function PUT(request: NextRequest) {
  try {
    const { name, studentId } = await request.json()

    if (typeof name !== 'string' || !name.trim()) {
      return NextResponse.json({ error: 'Name is required' }, { status: 400 })
    }

    // Get the current user
    const user = await getAuthUser()

    if (!user) {
      return NextResponse.json(
        { error: 'You must be logged in to update profiles' },
        { status: 401 },
      )
    }

    // Get user profile to check permissions
    const profile = await getProfile(user.id)

    if (!profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    }

    // Determine which profile to update
    let targetId = user.id

    if (studentId && (profile.role === 'admin' || profile.role === 'parent')) {
      if (typeof studentId !== 'string') {
        return NextResponse.json(
          { error: 'Profile not found or no permission to update' },
          { status: 404 },
        )
      }

      // Admin can update any student, parent can update their children
      if (profile.role === 'parent') {
        // Verify the student is their child
        const student = await getProfile(studentId)

        if (!student || student.parent_id !== user.id) {
          return NextResponse.json(
            { error: 'You can only update your own children' },
            { status: 403 },
          )
        }
      }
      targetId = studentId
    }

    // Update the profile
    let updatedProfile
    try {
      updatedProfile = await db
        .update(profiles)
        .set({ name: name.trim() })
        .where(eq(profiles.id, targetId))
        .returning({ id: profiles.id, name: profiles.name })
    } catch (updateError) {
      return NextResponse.json(
        {
          error: publicError('Failed to update profile', updateError),
        },
        { status: 500 },
      )
    }

    if (!updatedProfile || updatedProfile.length === 0) {
      return NextResponse.json(
        { error: 'Profile not found or no permission to update' },
        { status: 404 },
      )
    }

    return NextResponse.json({
      success: true,
      profile: updatedProfile[0],
      message: 'Name updated successfully',
    })
  } catch (error: unknown) {
    console.error('API error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}
