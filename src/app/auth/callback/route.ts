import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { profiles } from '@/lib/db/schema'
import {
  dashboardPathForRole,
  getAuthUser,
  getProfile,
} from '@/lib/auth/server'

// Better Auth sends the user here after Google login.
// This route makes sure a profile exists, then sends them to their dashboard.
export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url)
  const user = await getAuthUser()

  if (!user) {
    return NextResponse.redirect(new URL('/login', requestUrl.origin))
  }

  let profile = await getProfile(user.id)

  if (!profile) {
    // Create profile for new Google OAuth user. Default to parent role.
    await db
      .insert(profiles)
      .values({
        id: user.id,
        email: user.email,
        name: user.name || null,
        role: 'parent',
      })
      .onConflictDoNothing()
    profile = await getProfile(user.id)
  }

  const redirectPath = profile?.role ? dashboardPathForRole(profile.role) : '/'
  return NextResponse.redirect(new URL(redirectPath, requestUrl.origin))
}
