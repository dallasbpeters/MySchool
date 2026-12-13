'use client'

import { useEffect, useState } from 'react'
import { authClient } from '@/lib/auth/client'

export interface User {
  id: string
  email: string
  email_confirmed_at: string | null
  last_sign_in_at: string | null
  created_at: string
  user_metadata: {
    name?: string | null
    full_name?: string | null
    role?: string | null
    picture?: string | null
    avatar_url?: string | null
    avatar?: string | null
  }
}

interface Profile {
  id: string
  name: string | null
  email: string
  role: string | null
  parent_id: string | null
  created_at: string | null
  updated_at: string | null
}

interface UserData {
  user: User | null
  profile: Profile | null
  loading: boolean
}

export function useUser(): UserData {
  // tsconfig has strict: false, which breaks Better Auth's inferred types.
  const { data: session, isPending } = authClient.useSession() as {
    data: { user?: { id: string } } | null
    isPending: boolean
  }
  const sessionUserId = session?.user?.id ?? null

  const [userData, setUserData] = useState<UserData>({
    user: null,
    profile: null,
    loading: true,
  })

  useEffect(() => {
    if (isPending) return

    let mounted = true

    if (!sessionUserId) {
      setUserData({ user: null, profile: null, loading: false })
      return
    }

    // The session changed (login, logout, other tab). Load user + profile.
    fetch('/api/user', { credentials: 'include' })
      .then((response) => response.json())
      .then((data: { user: User | null; profile: Profile | null }) => {
        if (!mounted) return
        setUserData({
          user: data.user ?? null,
          profile: data.profile ?? null,
          loading: false,
        })
      })
      .catch(() => {
        if (!mounted) return
        setUserData({ user: null, profile: null, loading: false })
      })

    return () => {
      mounted = false
    }
  }, [sessionUserId, isPending])

  return userData
}
