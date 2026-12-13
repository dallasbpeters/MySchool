import { redirect } from 'next/navigation'
import { dashboardPathForRole, getAuthUserWithProfile } from '@/lib/auth/server'

// Old Supabase email-confirm links land here. Email confirmation is no longer
// needed, so send signed-in users to their dashboard and everyone else to login.
export async function GET() {
  const { user, profile } = await getAuthUserWithProfile()

  if (!user) {
    redirect('/login')
  }

  redirect(dashboardPathForRole(profile?.role))
}
