import { headers } from 'next/headers'
import { eq } from 'drizzle-orm'
import { auth } from '@/lib/auth/auth'
import { db } from '@/lib/db'
import { profiles, type Profile } from '@/lib/db/schema'

export interface AuthUser {
  id: string
  email: string
  name: string
  image: string | null
  emailVerified: boolean
  createdAt: Date
}

/**
 * The signed-in user, or null.
 * Replaces `supabase.auth.getUser()`.
 */
export async function getAuthUser(): Promise<AuthUser | null> {
  try {
    const result = await auth.api.getSession({ headers: await headers() })
    if (!result?.user) return null
    const { id, email, name, image, emailVerified, createdAt } = result.user
    return { id, email, name, image: image ?? null, emailVerified, createdAt }
  } catch (error) {
    console.error('getAuthUser failed:', error)
    return null
  }
}

/** The profile row for a user id, or null. */
export async function getProfile(userId: string): Promise<Profile | null> {
  const [profile] = await db
    .select()
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1)
  return profile ?? null
}

/** The signed-in user and their profile. Both null when signed out. */
export async function getAuthUserWithProfile(): Promise<{
  user: AuthUser | null
  profile: Profile | null
}> {
  const user = await getAuthUser()
  if (!user) return { user: null, profile: null }
  return { user, profile: await getProfile(user.id) }
}

/**
 * Supabase row-level security is gone. Routes must check access in code.
 * True when `actor` may read or change data that belongs to `studentId`.
 */
export async function canAccessStudent(
  actor: { id: string; role: string | null },
  studentId: string,
): Promise<boolean> {
  if (actor.role === 'admin') return true
  if (actor.id === studentId) return true
  if (actor.role !== 'parent') return false
  const student = await getProfile(studentId)
  return student?.parent_id === actor.id
}

export function dashboardPathForRole(role: string | null | undefined): string {
  if (role === 'admin') return '/admin'
  if (role === 'parent') return '/parent'
  return '/student'
}
