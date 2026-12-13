import { NextResponse } from 'next/server'
import { and, eq, isNotNull, ne } from 'drizzle-orm'
import { getAuthUserWithProfile } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { recommendations } from '@/lib/db/schema'

export async function GET() {
  try {
    // Get the current user and profile to determine role
    const { user, profile } = await getAuthUserWithProfile()

    if (!user) {
      return NextResponse.json({ categories: [], error: 'No user found' })
    }

    let data
    try {
      data = await db
        .select({ category: recommendations.category })
        .from(recommendations)
        .where(
          and(
            isNotNull(recommendations.category),
            ne(recommendations.category, ''),
            // Parents only see their own categories
            profile?.role !== 'admin'
              ? eq(recommendations.created_by, user.id)
              : undefined,
          ),
        )
    } catch (error) {
      console.error('Error fetching recommendation categories:', error)
      return NextResponse.json({
        categories: [],
        error: 'Failed to fetch categories',
      })
    }

    // Extract unique categories
    const uniqueCategories = [
      ...new Set(
        data
          .map((item) => item.category)
          .filter((category): category is string => !!category?.trim()),
      ),
    ]

    return NextResponse.json({
      categories: uniqueCategories.sort(),
    })
  } catch (error) {
    console.error('Unexpected error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}
