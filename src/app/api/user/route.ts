import { NextResponse } from 'next/server'
import { getAuthUserWithProfile } from '@/lib/auth/server'

export async function GET() {
  try {
    const { user, profile } = await getAuthUserWithProfile()

    if (!user) {
      return NextResponse.json({ user: null, profile: null })
    }

    return NextResponse.json({
      user: {
        id: user.id,
        email: user.email,
        email_confirmed_at: user.emailVerified ? user.createdAt : null,
        last_sign_in_at: null,
        created_at: user.createdAt,
        // Kept so older front-end code that reads user_metadata still works.
        user_metadata: {
          name: profile?.name ?? user.name,
          full_name: profile?.name ?? user.name,
          role: profile?.role ?? null,
          // The Google photo, when there is one.
          avatar_url: user.image,
          picture: user.image,
          avatar: user.image,
        },
      },
      profile,
    })
  } catch (error: unknown) {
    console.error('API error:', error)

    return NextResponse.json({ user: null, profile: null })
  }
}
