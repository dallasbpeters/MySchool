import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'

// Column keys use snake_case on purpose. API responses keep the same
// shape the front end already reads (parent_id, due_date, ...).

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: 'date' })

// ---------------------------------------------------------------------------
// Better Auth tables (login, sessions, OAuth accounts)
// ---------------------------------------------------------------------------

export const user = pgTable('user', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
})

export const session = pgTable(
  'session',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    expiresAt: timestamptz('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => [index('idx_session_user_id').on(t.userId)],
)

export const account = pgTable(
  'account',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamptz('access_token_expires_at'),
    refreshTokenExpiresAt: timestamptz('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index('idx_account_user_id').on(t.userId)],
)

export const verification = pgTable(
  'verification',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index('idx_verification_identifier').on(t.identifier)],
)

// ---------------------------------------------------------------------------
// App tables
// ---------------------------------------------------------------------------

export const profiles = pgTable(
  'profiles',
  {
    // Same id as the Better Auth user (and the old Supabase auth user).
    id: uuid('id')
      .primaryKey()
      .references(() => user.id, { onDelete: 'cascade' }),
    email: text('email').notNull().unique(),
    name: text('name'),
    role: text('role').default('student'),
    parent_id: uuid('parent_id').references((): AnyPgColumn => profiles.id),
    created_at: timestamptz('created_at').defaultNow(),
    updated_at: timestamptz('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check(
      'profiles_role_check',
      sql`${t.role} IN ('parent', 'student', 'admin')`,
    ),
    index('idx_profiles_parent_id').on(t.parent_id),
  ],
)

export const signup_codes = pgTable('signup_codes', {
  id: uuid('id').primaryKey().defaultRandom(),
  parent_id: uuid('parent_id')
    .notNull()
    .references(() => profiles.id, { onDelete: 'cascade' }),
  code: text('code').notNull().unique(),
  child_name: text('child_name').notNull(),
  used: boolean('used').default(false),
  used_by: uuid('used_by').references(() => user.id, { onDelete: 'set null' }),
  expires_at: timestamptz('expires_at').default(sql`now() + interval '7 days'`),
  created_at: timestamptz('created_at').defaultNow(),
})

export const assignments = pgTable(
  'assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    parent_id: uuid('parent_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    content: jsonb('content'),
    links: jsonb('links'),
    due_date: date('due_date').notNull(),
    category: text('category'),
    is_recurring: boolean('is_recurring').default(false),
    recurrence_pattern: jsonb('recurrence_pattern'),
    recurrence_end_date: date('recurrence_end_date'),
    next_due_date: date('next_due_date'),
    created_at: timestamptz('created_at').defaultNow(),
    updated_at: timestamptz('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('idx_assignments_parent_id').on(t.parent_id),
    index('idx_assignments_is_recurring').on(t.is_recurring),
    index('idx_assignments_next_due_date')
      .on(t.next_due_date)
      .where(sql`${t.is_recurring} = true`),
  ],
)

export const student_assignments = pgTable(
  'student_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assignment_id: uuid('assignment_id')
      .notNull()
      .references(() => assignments.id, { onDelete: 'cascade' }),
    student_id: uuid('student_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    completed: boolean('completed').default(false),
    completed_at: timestamptz('completed_at'),
    // Set for one instance of a recurring assignment. NULL otherwise.
    instance_date: date('instance_date'),
    created_at: timestamptz('created_at').defaultNow(),
  },
  (t) => [
    unique('student_assignments_assignment_student_instance_key')
      .on(t.assignment_id, t.student_id, t.instance_date)
      .nullsNotDistinct(),
    index('idx_student_assignments_student_id').on(t.student_id),
  ],
)

export const assignment_notes = pgTable(
  'assignment_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    student_id: uuid('student_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    assignment_id: uuid('assignment_id').references(() => assignments.id, {
      onDelete: 'cascade',
    }),
    title: text('title').notNull(),
    content: text('content'),
    category: text('category').notNull(),
    created_at: timestamptz('created_at').defaultNow(),
    updated_at: timestamptz('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('idx_assignment_notes_student_id').on(t.student_id),
    index('idx_assignment_notes_assignment_id').on(t.assignment_id),
    index('idx_assignment_notes_category').on(t.category),
  ],
)

// Older notes table. The dashboard still reads it.
export const notes = pgTable(
  'notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    student_id: uuid('student_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    content: text('content'),
    category: text('category'),
    created_at: timestamptz('created_at').defaultNow(),
    updated_at: timestamptz('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index('idx_notes_student_id').on(t.student_id)],
)

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    user_id: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    message: text('message').notNull(),
    type: text('type').notNull().default('info'),
    read: boolean('read').default(false),
    created_at: timestamptz('created_at').defaultNow(),
    metadata: jsonb('metadata').default({}),
  },
  (t) => [
    index('idx_notifications_user_id').on(t.user_id),
    index('idx_notifications_read').on(t.read),
    index('idx_notifications_created_at').on(t.created_at),
  ],
)

export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    description: text('description'),
    start_date: timestamptz('start_date').notNull(),
    end_date: timestamptz('end_date').notNull(),
    color: text('color').default('blue'),
    user_id: uuid('user_id').references(() => profiles.id, {
      onDelete: 'cascade',
    }),
    created_by: uuid('created_by').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    created_at: timestamptz('created_at').defaultNow(),
    updated_at: timestamptz('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('idx_events_user_id').on(t.user_id),
    index('idx_events_start_date').on(t.start_date),
  ],
)

export const recommendations = pgTable(
  'recommendations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    content: jsonb('content'),
    category: text('category'),
    links: jsonb('links').default([]),
    created_by: uuid('created_by').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    parent_name: text('parent_name'),
    created_at: timestamptz('created_at').defaultNow(),
    updated_at: timestamptz('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index('idx_recommendations_created_by').on(t.created_by)],
)

export type Profile = typeof profiles.$inferSelect
export type Assignment = typeof assignments.$inferSelect
export type StudentAssignment = typeof student_assignments.$inferSelect
export type AssignmentNote = typeof assignment_notes.$inferSelect
export type Notification = typeof notifications.$inferSelect
export type CalendarEvent = typeof events.$inferSelect
export type Recommendation = typeof recommendations.$inferSelect
export type SignupCode = typeof signup_codes.$inferSelect
