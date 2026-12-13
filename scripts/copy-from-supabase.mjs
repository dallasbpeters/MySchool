// Copies users and data from the old Supabase database to the new Neon database.
//
// Usage:
//   SUPABASE_DB_URL="postgresql://postgres...." node scripts/copy-from-supabase.mjs
//   Add --dry-run to only print row counts.
//
// It reads DATABASE_URL (Neon) from .env.local.
// It never changes the Supabase database.
// All writes to Neon are one transaction: a failure copies nothing.
// It is safe to run again: rows that already exist in Neon are skipped.
import { existsSync } from 'node:fs'
import pg from 'pg'

if (existsSync('.env.local')) process.loadEnvFile('.env.local')

const dryRun = process.argv.includes('--dry-run')
const sourceUrl = process.env.SUPABASE_DB_URL
const targetUrl = process.env.DATABASE_URL

if (!sourceUrl || !targetUrl) {
  console.error('Set SUPABASE_DB_URL (old) and DATABASE_URL (new).')
  process.exit(1)
}

const source = new pg.Client({
  connectionString: sourceUrl,
  ssl: { rejectUnauthorized: false },
})
const target = new pg.Client({ connectionString: targetUrl })

// Parents before children. Tables that point at other tables come later.
// The order matters: Neon checks every foreign key during the copy.
const TABLES = [
  'profiles',
  'signup_codes',
  'assignments',
  'student_assignments',
  'assignment_notes',
  'notes',
  'events',
  'recommendations',
  'notifications',
]

const quote = (name) => `"${name.replace(/"/g, '""')}"`

async function columnsOf(client, table) {
  const { rows } = await client.query(
    `select column_name, data_type from information_schema.columns
     where table_schema = 'public' and table_name = $1`,
    [table],
  )
  return new Map(rows.map((r) => [r.column_name, r.data_type]))
}

async function insertRows(table, columns, types, rows) {
  let inserted = 0
  for (const row of rows) {
    const values = columns.map((c) => {
      const value = row[c]
      // pg turns JS arrays into Postgres arrays. json columns need JSON text.
      if (
        value !== null &&
        (types.get(c) === 'jsonb' || types.get(c) === 'json')
      ) {
        return JSON.stringify(value)
      }
      return value
    })
    const result = await target.query(
      `insert into ${quote(table)} (${columns.map(quote).join(', ')})
       values (${columns.map((_, i) => `$${i + 1}`).join(', ')})
       on conflict do nothing`,
      values,
    )
    inserted += result.rowCount
  }
  return inserted
}

async function copyUsers() {
  const { rows: users } = await source.query(
    `select id, email, encrypted_password, email_confirmed_at, created_at, updated_at,
            raw_user_meta_data
     from auth.users where email is not null order by created_at`,
  )
  const { rows: identities } = await source.query(
    `select user_id, provider, provider_id, created_at, updated_at
     from auth.identities where provider <> 'email'`,
  )
  console.log(
    `users: ${users.length} found, ${identities.length} social logins`,
  )

  // An email that Neon already has under another id cannot be copied:
  // that person's rows would point at a user that does not exist.
  const { rows: existing } = await target.query(`select id, email from "user"`)
  const idByEmail = new Map(existing.map((r) => [r.email.toLowerCase(), r.id]))
  const clashes = users.filter((u) => {
    const neonId = idByEmail.get(u.email.toLowerCase())
    return neonId && neonId !== u.id
  })
  if (clashes.length > 0) {
    throw new Error(
      `These emails already exist in Neon under another id. Delete them in Neon, then run again: ${clashes
        .map((u) => u.email)
        .join(', ')}`,
    )
  }
  if (dryRun) return

  let userCount = 0
  let skippedPasswords = 0
  let accountCount = 0
  for (const u of users) {
    const meta = u.raw_user_meta_data ?? {}
    const name = meta.full_name || meta.name || u.email.split('@')[0]
    const result = await target.query(
      `insert into "user" (id, name, email, email_verified, image, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing`,
      [
        u.id,
        name,
        u.email.toLowerCase(),
        u.email_confirmed_at !== null,
        meta.avatar_url || meta.picture || null,
        u.created_at,
        u.updated_at ?? u.created_at,
      ],
    )
    userCount += result.rowCount

    // Password login. Supabase stores a bcrypt hash. Better Auth is set to bcrypt too.
    // Supabase blocked login until the email was confirmed. Better Auth does not,
    // so a user who never confirmed gets no password. They can use "forgot password".
    if (u.encrypted_password && u.email_confirmed_at === null) skippedPasswords += 1
    if (u.encrypted_password && u.email_confirmed_at !== null) {
      const exists = await target.query(
        `select 1 from account where user_id = $1 and provider_id = 'credential'`,
        [u.id],
      )
      if (exists.rowCount === 0) {
        await target.query(
          `insert into account (account_id, provider_id, user_id, password, created_at, updated_at)
           values ($1, 'credential', $2, $3, $4, $5)`,
          [
            u.id,
            u.id,
            u.encrypted_password,
            u.created_at,
            u.updated_at ?? u.created_at,
          ],
        )
        accountCount += 1
      }
    }
  }

  // Google (and other social) logins.
  const copiedUsers = new Set(users.map((u) => u.id))
  for (const identity of identities) {
    if (!copiedUsers.has(identity.user_id)) continue
    const exists = await target.query(
      `select 1 from account where user_id = $1 and provider_id = $2`,
      [identity.user_id, identity.provider],
    )
    if (exists.rowCount === 0) {
      await target.query(
        `insert into account (account_id, provider_id, user_id, created_at, updated_at)
         values ($1, $2, $3, $4, $5)`,
        [
          identity.provider_id,
          identity.provider,
          identity.user_id,
          identity.created_at,
          identity.updated_at ?? identity.created_at,
        ],
      )
      accountCount += 1
    }
  }
  console.log(`users: ${userCount} copied, ${accountCount} logins copied`)
  if (skippedPasswords > 0) {
    console.warn(
      `users: ${skippedPasswords} passwords NOT copied (email never confirmed).`,
    )
  }
}

async function copyTable(table) {
  const sourceColumns = await columnsOf(source, table)
  const targetColumns = await columnsOf(target, table)
  if (sourceColumns.size === 0) {
    console.log(`${table}: not in Supabase, skipped`)
    return
  }

  const shared = [...sourceColumns.keys()].filter((c) => targetColumns.has(c))
  const missing = [...sourceColumns.keys()].filter(
    (c) => !targetColumns.has(c),
  )
  if (missing.length > 0) {
    console.warn(
      `${table}: Neon has no column for [${missing.join(', ')}]. These values are NOT copied.`,
    )
  }

  // Self-reference: rows with no parent first.
  // student_assignments: Neon allows one row per assignment, student and date.
  // Of old duplicate rows, keep a completed one.
  const order =
    table === 'profiles'
      ? 'order by (parent_id is not null), created_at'
      : table === 'student_assignments'
        ? 'order by completed desc'
        : ''
  const { rows } = await source.query(
    `select ${shared.map(quote).join(', ')} from public.${quote(table)} ${order}`,
  )
  if (dryRun) {
    console.log(`${table}: ${rows.length} rows found`)
    return
  }
  const inserted = await insertRows(table, shared, targetColumns, rows)
  console.log(`${table}: ${inserted} of ${rows.length} rows copied`)
}

await source.connect()
await target.connect()
try {
  // New assignments make no notifications here: the trigger reads
  // student_assignments, and those rows are copied after the assignments.
  if (!dryRun) await target.query('begin')
  await copyUsers()
  for (const table of TABLES) {
    await copyTable(table)
  }
  if (!dryRun) await target.query('commit')
  console.log(dryRun ? 'Dry run done. Nothing was written.' : 'Copy done.')
} catch (error) {
  if (!dryRun) await target.query('rollback').catch(() => {})
  console.error('Copy failed. Nothing was written to Neon.')
  console.error(error)
  process.exitCode = 1
} finally {
  await source.end()
  await target.end()
}
