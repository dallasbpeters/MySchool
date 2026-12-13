import { NextRequest, NextResponse } from 'next/server'
import { desc, eq } from 'drizzle-orm'
import { validateAuth } from '@/lib/auth/session-middleware'
import { db } from '@/lib/db'
import { recommendations as recommendationsTable } from '@/lib/db/schema'

export async function GET(request: NextRequest) {
  try {
    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)

    if (authError || !user) {
      return NextResponse.json({ recommendations: [], error: 'Authentication failed' })
    }

    let recommendations = []

    // Fetch all recommendations globally for all users
    try {
      recommendations = await db
        .select()
        .from(recommendationsTable)
        .orderBy(desc(recommendationsTable.created_at))
    } catch (error) {
      console.error('Error fetching recommendations:', error)
      return NextResponse.json({
        recommendations: [],
        error: 'Failed to fetch recommendations',
      })
    }

    return NextResponse.json(
      {
        recommendations,
        profile: {
          role: user.role,
          parent_id: user.parent_id,
        },
      },
      {
        headers: {
          'Cache-Control': 'private, no-store',
        },
      },
    )
  } catch (error) {
    console.error('Unexpected error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}

export async function POST(request: NextRequest) {
  try {
    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 },
      )
    }

    // Only parents and admins may create recommendations
    if (user.role !== 'parent' && user.role !== 'admin') {
      return NextResponse.json(
        { error: 'Only parents and admins can create recommendations' },
        { status: 403 },
      )
    }

    const body = await request.json()
    const { title, content, category, links } = body

    // Validation
    if (!title || !title.trim()) {
      return NextResponse.json({ error: 'Title is required' }, { status: 400 })
    }

    // Insert recommendation
    let data
    try {
      ;[data] = await db
        .insert(recommendationsTable)
        .values({
          title: title.trim(),
          content,
          category: category?.trim() || null,
          links: links || [],
          created_by: user.id,
          parent_name: `${user.first_name || ''} ${user.last_name || ''}`.trim() || null,
        })
        .returning()
    } catch (error) {
      console.error('Error creating recommendation:', error)
      return NextResponse.json(
        { error: 'Failed to create recommendation' },
        { status: 500 },
      )
    }

    return NextResponse.json({
      recommendation: data,
      message: 'Recommendation created successfully',
    })
  } catch (error) {
    console.error('Unexpected error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}

export async function PUT(request: NextRequest) {
  try {
    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 },
      )
    }

    const url = new URL(request.url)
    const id = url.searchParams.get('id')

    if (!id) {
      return NextResponse.json(
        { error: 'Recommendation ID is required' },
        { status: 400 },
      )
    }

    const body = await request.json()
    const { title, content, category, links } = body

    // Validation
    if (!title || !title.trim()) {
      return NextResponse.json({ error: 'Title is required' }, { status: 400 })
    }

    // Update recommendation - only the creator or an admin may change it
    let data
    try {
      const [existing] = await db
        .select({ created_by: recommendationsTable.created_by })
        .from(recommendationsTable)
        .where(eq(recommendationsTable.id, id))
        .limit(1)

      if (!existing) {
        return NextResponse.json(
          { error: 'Recommendation not found' },
          { status: 404 },
        )
      }

      if (user.role !== 'admin' && existing.created_by !== user.id) {
        return NextResponse.json(
          { error: 'You do not have permission to update this recommendation' },
          { status: 403 },
        )
      }

      ;[data] = await db
        .update(recommendationsTable)
        .set({
          title: title.trim(),
          content,
          category: category?.trim() || null,
          links: links || [],
        })
        .where(eq(recommendationsTable.id, id))
        .returning()

      if (!data) {
        return NextResponse.json(
          { error: 'Recommendation not found' },
          { status: 404 },
        )
      }
    } catch (error) {
      console.error('Error updating recommendation:', error)
      return NextResponse.json(
        { error: 'Failed to update recommendation' },
        { status: 500 },
      )
    }

    return NextResponse.json({
      recommendation: data,
      message: 'Recommendation updated successfully',
    })
  } catch (error) {
    console.error('Unexpected error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}

export async function DELETE(request: NextRequest) {
  try {
    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 },
      )
    }

    const url = new URL(request.url)
    const id = url.searchParams.get('id')

    if (!id) {
      return NextResponse.json(
        { error: 'Recommendation ID is required' },
        { status: 400 },
      )
    }

    // Delete recommendation - only the creator or an admin may delete it
    try {
      const [existing] = await db
        .select({ created_by: recommendationsTable.created_by })
        .from(recommendationsTable)
        .where(eq(recommendationsTable.id, id))
        .limit(1)

      if (
        existing &&
        user.role !== 'admin' &&
        existing.created_by !== user.id
      ) {
        return NextResponse.json(
          { error: 'You do not have permission to delete this recommendation' },
          { status: 403 },
        )
      }

      await db
        .delete(recommendationsTable)
        .where(eq(recommendationsTable.id, id))
    } catch (error) {
      console.error('Error deleting recommendation:', error)
      return NextResponse.json(
        { error: 'Failed to delete recommendation' },
        { status: 500 },
      )
    }

    return NextResponse.json({
      message: 'Recommendation deleted successfully',
    })
  } catch (error) {
    console.error('Unexpected error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}
