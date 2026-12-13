import { NextRequest, NextResponse } from 'next/server'
import { APIError } from 'better-auth/api'
import { and, eq, gt, isNull, or } from 'drizzle-orm'
import { auth } from '@/lib/auth/auth'
import { db } from '@/lib/db'
import { profiles, signup_codes, user } from '@/lib/db/schema'

export async function POST(request: NextRequest) {
  try {
    const { email, password, name, role, signupCode } = await request.json()

    if (!email || !password || !role) {
      return NextResponse.json(
        { error: 'Email, password, and role are required' },
        { status: 400 },
      )
    }

    // Nobody can make themselves an admin at signup.
    if (role !== 'parent' && role !== 'student') {
      return NextResponse.json({ error: 'Invalid role' }, { status: 400 })
    }

    // Use name if provided, otherwise derive from email
    const userName = name || email.split('@')[0]

    // If student, validate signup code first
    let parentId: string | null = null
    let childName = userName
    let codeClaimed = false
    const normalizedCode =
      typeof signupCode === 'string' ? signupCode.trim().toUpperCase() : ''

    // Better Auth hides that an email is taken. Check here, before a
    // signup code is claimed, so the person gets a clear answer.
    const [taken] = await db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, String(email).trim().toLowerCase()))
      .limit(1)
    if (taken) {
      return NextResponse.json(
        { error: 'An account with this email already exists' },
        { status: 400 },
      )
    }

    if (role === 'student') {
      if (!normalizedCode) {
        return NextResponse.json(
          { error: 'Signup code is required for students' },
          { status: 400 },
        )
      }

      // Claim the code in one statement. Two sign-ups at the same time
      // cannot both get it: only one update finds `used = false`.
      const [claimed] = await db
        .update(signup_codes)
        .set({ used: true })
        .where(
          and(
            eq(signup_codes.code, normalizedCode),
            eq(signup_codes.used, false),
            or(
              isNull(signup_codes.expires_at),
              gt(signup_codes.expires_at, new Date()),
            ),
          ),
        )
        .returning({
          parent_id: signup_codes.parent_id,
          child_name: signup_codes.child_name,
        })

      if (!claimed) {
        const [existing] = await db
          .select({ used: signup_codes.used })
          .from(signup_codes)
          .where(eq(signup_codes.code, normalizedCode))
          .limit(1)
        return NextResponse.json(
          {
            error: existing?.used
              ? 'This signup code has already been used'
              : 'Invalid signup code',
          },
          { status: 400 },
        )
      }

      parentId = claimed.parent_id
      childName = claimed.child_name
      codeClaimed = true
    }

    // Gives the code back when the sign-up fails after the claim.
    const releaseCode = async () => {
      if (!codeClaimed) return
      await db
        .update(signup_codes)
        .set({ used: false })
        .where(eq(signup_codes.code, normalizedCode))
        .catch((error) => console.error('Failed to release signup code:', error))
    }

    // Create the user. They are signed in after they confirm their email.
    let createdUser
    try {
      const result = await auth.api.signUpEmail({
        // The link in the confirmation email ends on this page.
        body: { email, password, name: childName, callbackURL: '/auth/callback' },
        headers: request.headers,
      })
      createdUser = result.user
    } catch (error) {
      await releaseCode()
      if (error instanceof APIError) {
        return NextResponse.json(
          { error: error.message || 'Signup failed' },
          { status: 400 },
        )
      }
      throw error
    }

    if (!createdUser) {
      await releaseCode()
      return NextResponse.json(
        { error: 'User creation failed' },
        { status: 500 },
      )
    }

    // Create profile in database
    try {
      const profileData = {
        id: createdUser.id,
        // The same lower-case email that Better Auth stored.
        email: createdUser.email,
        name: childName as string,
        role: role as string,
        parent_id: role === 'student' ? parentId : null,
      }

      await db
        .insert(profiles)
        .values(profileData)
        .onConflictDoUpdate({
          target: profiles.id,
          set: {
            email: profileData.email,
            name: profileData.name,
            role: profileData.role,
            parent_id: profileData.parent_id,
          },
        })
    } catch (profileError) {
      console.error('Profile creation failed:', profileError)
      // A user with no profile cannot use the app and blocks the email.
      // Remove the user (sessions and logins go with it) and free the code.
      await db
        .delete(user)
        .where(eq(user.id, createdUser.id))
        .catch((error) => console.error('Failed to remove user:', error))
      await releaseCode()
      return NextResponse.json(
        { error: 'Profile creation failed' },
        { status: 500 },
      )
    }

    if (codeClaimed) {
      await db
        .update(signup_codes)
        .set({ used_by: createdUser.id })
        .where(eq(signup_codes.code, normalizedCode))
        .catch((error) => console.error('Failed to set used_by:', error))
    }

    return NextResponse.json({
      success: true,
      user: createdUser,
    })
  } catch (error: unknown) {
    console.error('API error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}
