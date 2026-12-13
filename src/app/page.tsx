import { redirect } from 'next/navigation'
import { dashboardPathForRole, getAuthUserWithProfile } from '@/lib/auth/server'

export const dynamic = 'force-dynamic'

export default async function Home() {
  const { user, profile } = await getAuthUserWithProfile()

  if (!user) {
    redirect('/login')
  }

  // No profile or unknown role defaults to the student view.
  redirect(dashboardPathForRole(profile?.role))
}
