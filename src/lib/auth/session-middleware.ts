import { NextRequest } from 'next/server'
import { getAuthUserWithProfile } from '@/lib/auth/server'

export interface SessionUser {
  id: string
  email: string
  role: string
  parent_id?: string
  first_name?: string
  last_name?: string
}

export interface SessionValidationResult {
  user: SessionUser | null
  error?: string
}

/**
 * The signed-in user and their role, read from the Better Auth session and
 * the profiles table.
 *
 * It does NOT trust request headers (X-User-Id, X-User-Role) or the old
 * `session` cookie. The database no longer has row-level security, so this
 * check is the only thing between a request and the data.
 */
export async function validateAuth(
  _request?: NextRequest,
): Promise<SessionValidationResult> {
  try {
    const { user, profile } = await getAuthUserWithProfile()

    if (!user) {
      return { user: null, error: 'Authentication failed' }
    }

    if (!profile) {
      return { user: null, error: 'Profile not found' }
    }

    return {
      user: {
        id: user.id,
        email: user.email || '',
        role: profile.role ?? 'student',
        parent_id: profile.parent_id ?? undefined,
        first_name: profile.name?.split(' ')[0],
        last_name: profile.name?.split(' ').slice(1).join(' '),
      },
    }
  } catch (error) {
    console.error('Auth validation error:', error)
    return { user: null, error: 'Authentication failed' }
  }
}

/** Same check as validateAuth. Kept for older imports. */
export const validateSession = validateAuth
