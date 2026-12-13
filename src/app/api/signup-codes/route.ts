import { NextResponse } from 'next/server'
import { and, desc, eq } from 'drizzle-orm'
import { getAuthUser, getProfile } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { signup_codes } from '@/lib/db/schema'
import { publicError } from '@/lib/api-error'

export async function POST(request: Request) {
  // Get the authenticated user
  const user = await getAuthUser()

  if (!user) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  }

  let body
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  const { code, child_name, expires_at } = body ?? {}

  if (
    typeof code !== 'string' ||
    !code.trim() ||
    typeof child_name !== 'string' ||
    !child_name.trim()
  ) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  const expiresAt = expires_at ? new Date(expires_at) : undefined
  if (expiresAt && Number.isNaN(expiresAt.getTime())) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  try {
    // Only parents (and admins) create signup codes. A code makes the new
    // account a child of its owner, so a student must not be able to make one.
    const profile = await getProfile(user.id)
    if (!profile || (profile.role !== 'parent' && profile.role !== 'admin')) {
      return NextResponse.json(
        { error: 'Only parents can create signup codes' },
        { status: 403 },
      )
    }

    // The owner is always the signed-in user, never a value from the request
    const [data] = await db
      .insert(signup_codes)
      .values({
        parent_id: user.id,
        code: code.trim().toUpperCase(),
        child_name,
        expires_at: expiresAt,
        used: false,
      })
      .returning()

    return NextResponse.json({ success: true, data })
  } catch (error) {
    return NextResponse.json(
      {
        error: publicError('Failed to create code', error),
      },
      { status: 500 },
    )
  }
}

export async function GET() {
  // Get the authenticated user
  const user = await getAuthUser()

  if (!user) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  }

  try {
    // Get signup codes for this user
    const data = await db
      .select()
      .from(signup_codes)
      .where(eq(signup_codes.parent_id, user.id))
      .orderBy(desc(signup_codes.created_at))

    return NextResponse.json({ success: true, data })
  } catch (error) {
    return NextResponse.json(
      {
        error: publicError('Failed to load codes', error),
      },
      { status: 500 },
    )
  }
}

export async function DELETE(request: Request) {
  // Get the authenticated user
  const user = await getAuthUser()

  if (!user) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  }

  let codeId: string | null
  try {
    const { searchParams } = new URL(request.url)
    codeId = searchParams.get('id')
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  if (!codeId) {
    return NextResponse.json({ error: 'Code ID required' }, { status: 400 })
  }

  try {
    // Delete signup code
    await db
      .delete(signup_codes)
      .where(
        and(
          eq(signup_codes.id, codeId),
          eq(signup_codes.parent_id, user.id), // Ensure user can only delete their own codes
        ),
      )

    return NextResponse.json({ success: true })
  } catch (error) {
    return NextResponse.json(
      {
        error: publicError('Failed to delete code', error),
      },
      { status: 500 },
    )
  }
}
