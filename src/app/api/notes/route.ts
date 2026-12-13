import { NextRequest, NextResponse } from 'next/server'
import { and, desc, eq } from 'drizzle-orm'
import { validateAuth } from '@/lib/auth/session-middleware'
import { canAccessStudent, getAuthUserWithProfile, getAuthUser } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { assignment_notes } from '@/lib/db/schema'
import { publicError } from '@/lib/api-error'

export async function GET(request: NextRequest) {
  try {
    const url = new URL(request.url)
    const category = url.searchParams.get('category')
    const studentId = url.searchParams.get('studentId') // Allow specifying student ID

    // Use session-based authentication
    const { user, error: authError } = await validateAuth(request)
    
    if (authError || !user) {
      return NextResponse.json({ notes: [], error: 'Authentication failed' })
    }

    // Determine which student's notes to fetch
    const targetStudentId = studentId || user.id

    // If studentId is provided, verify the user has access to view that student's notes
    if (studentId && studentId !== user.id) {
      // Only admins and parents (for their own children) can view other students' notes
      const allowed = await canAccessStudent(
        { id: user.id, role: user.role },
        studentId,
      )
      if (!allowed) {
        return NextResponse.json({ notes: [], error: 'Access denied' })
      }
    }

    let notes
    try {
      notes = await db
        .select({
          id: assignment_notes.id,
          title: assignment_notes.title,
          content: assignment_notes.content,
          category: assignment_notes.category,
          created_at: assignment_notes.created_at,
          updated_at: assignment_notes.updated_at,
          assignment_id: assignment_notes.assignment_id,
          student_id: assignment_notes.student_id,
        })
        .from(assignment_notes)
        .where(
          and(
            eq(assignment_notes.student_id, targetStudentId),
            // Filter by category if provided
            category ? eq(assignment_notes.category, category) : undefined,
          ),
        )
        .orderBy(desc(assignment_notes.created_at))
    } catch (notesError) {
      return NextResponse.json({
        notes: [],
        error: publicError('Request failed', notesError),
      })
    }

    // Handle JSONB content format - extract HTML for compatibility
    const processedNotes = notes.map((note) => ({
      ...note,
      content: note.content || null,
    }))

    return NextResponse.json({ notes: processedNotes })
  } catch (error: unknown) {
    console.error('API error:', error)
    return NextResponse.json({ notes: [], error: 'Internal server error' })
  }
}

export async function POST(request: NextRequest) {
  try {
    const requestBody = await request.json()
    const { category, title, content, assignment_id, studentId } = requestBody

    if (!title?.trim()) {
      return NextResponse.json(
        { error: 'Note title is required' },
        { status: 400 },
      )
    }

    if (!category?.trim()) {
      return NextResponse.json(
        { error: 'Category is required' },
        { status: 400 },
      )
    }

    // Get the current user
    const { user, profile } = await getAuthUserWithProfile()

    if (!user) {
      return NextResponse.json(
        { error: 'You must be logged in to create notes' },
        { status: 401 },
      )
    }

    // Determine which student the note should be created for
    // If studentId is provided, use it (for parents creating notes for children)
    // Otherwise use the current user's ID
    const targetStudentId = studentId || user.id

    // A note for another student is allowed only for that student's parent or an admin
    if (
      targetStudentId !== user.id &&
      !(await canAccessStudent(
        { id: user.id, role: profile?.role ?? null },
        targetStudentId,
      ))
    ) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }

    // Create the note - content column is text, the object is stored as JSON text
    const noteDataToInsert = {
      student_id: targetStudentId,
      category: category.trim(),
      title: title.trim(),
      content: content
        ? JSON.stringify({ html: content, type: 'tiptap' })
        : null,
      assignment_id: assignment_id || null,
    }

    let noteData
    try {
      ;[noteData] = await db
        .insert(assignment_notes)
        .values(noteDataToInsert)
        .returning()
    } catch (noteError) {
      return NextResponse.json(
        { error: publicError('Failed to create note', noteError) },
        { status: 500 },
      )
    }

    return NextResponse.json({
      success: true,
      note: noteData,
      message: `Note "${title.trim()}" created successfully`,
    })
  } catch (error: unknown) {
    console.error('API error:', error)
    const errorMessage =
      error instanceof Error ? error.message : 'Unknown error'
    const errorStack = error instanceof Error ? error.stack : undefined

    console.error('Detailed error info:', {
      message: errorMessage,
      stack: errorStack,
      error,
    })

    return NextResponse.json(
      {
        error: 'Internal server error',
        details:
          process.env.NODE_ENV === 'development' ? errorMessage : undefined,
        stack: process.env.NODE_ENV === 'development' ? errorStack : undefined,
      },
      { status: 500 },
    )
  }
}

export async function PUT(request: NextRequest) {
  try {
    const url = new URL(request.url)
    const noteId = url.searchParams.get('id')

    if (!noteId) {
      return NextResponse.json(
        { error: 'Note ID is required' },
        { status: 400 },
      )
    }

    const { title, content } = await request.json()

    if (!title?.trim()) {
      return NextResponse.json(
        { error: 'Note title is required' },
        { status: 400 },
      )
    }

    // Get the current user
    const user = await getAuthUser()

    if (!user) {
      return NextResponse.json(
        { error: 'You must be logged in to update notes' },
        { status: 401 },
      )
    }

    // Update the note
    let noteData
    try {
      ;[noteData] = await db
        .update(assignment_notes)
        .set({
          title: title.trim(),
          content: content,
        })
        .where(
          and(
            eq(assignment_notes.id, noteId),
            eq(assignment_notes.student_id, user.id), // Ensure user can only update their own notes
          ),
        )
        .returning()
    } catch (noteError) {
      return NextResponse.json(
        { error: publicError('Failed to update note', noteError) },
        { status: 500 },
      )
    }

    if (!noteData) {
      return NextResponse.json(
        { error: 'Note not found or you do not have permission to update it' },
        { status: 404 },
      )
    }

    return NextResponse.json({
      success: true,
      note: noteData,
      message: `Note "${title.trim()}" updated successfully`,
    })
  } catch (error: unknown) {
    console.error('API error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const url = new URL(request.url)
    const noteId = url.searchParams.get('id')

    if (!noteId) {
      return NextResponse.json(
        { error: 'Note ID is required' },
        { status: 400 },
      )
    }

    // Get the current user
    const user = await getAuthUser()

    if (!user) {
      return NextResponse.json(
        { error: 'You must be logged in to delete notes' },
        { status: 401 },
      )
    }

    // Delete the note
    try {
      await db.delete(assignment_notes).where(
        and(
          eq(assignment_notes.id, noteId),
          eq(assignment_notes.student_id, user.id), // Ensure user can only delete their own notes
        ),
      )
    } catch (deleteError) {
      return NextResponse.json(
        { error: publicError('Failed to delete note', deleteError) },
        { status: 500 },
      )
    }

    return NextResponse.json({
      success: true,
      message: 'Note deleted successfully',
    })
  } catch (error: unknown) {
    console.error('API error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}
